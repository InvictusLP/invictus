//! A block is the unit of delivery. The block filter returns matching
//! transactions and watched account writes with their hash and parent.
use super::*;
use invictus_protocols::solana::base58;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_stream::{Stream, StreamExt};
use yellowstone_grpc_proto::prelude as pb;

pub(super) fn subscription(
    programs: &Programs,
    watched: &[String],
    from: u64,
) -> pb::SubscribeRequest {
    let include = programs
        .keys()
        .cloned()
        .chain(watched.iter().cloned())
        .collect();
    pb::SubscribeRequest {
        commitment: Some(pb::CommitmentLevel::Confirmed as i32),
        from_slot: Some(from),
        blocks: [(
            "pools".into(),
            pb::SubscribeRequestFilterBlocks {
                account_include: include,
                include_transactions: Some(true),
                include_accounts: Some(true),
                include_entries: Some(false),
                ..Default::default()
            },
        )]
        .into(),
        slots: [(
            "forks".into(),
            pb::SubscribeRequestFilterSlots {
                filter_by_commitment: Some(false),
                interslot_updates: Some(false),
            },
        )]
        .into(),
        ..Default::default()
    }
}

pub(super) enum Message {
    Block(Box<pb::SubscribeUpdateBlock>),
    Dead(u64),
    Final(u64),
}
async fn receive<S, E>(mut source: S, send: mpsc::Sender<Message>)
where
    S: Stream<Item = Result<pb::SubscribeUpdate, E>> + Unpin,
{
    use pb::subscribe_update::UpdateOneof::*;
    while let Some(Ok(update)) = source.next().await {
        let msg = match update.update_oneof {
            Some(Block(b)) => Message::Block(Box::new(b)),
            Some(Slot(s)) if s.status == pb::SlotStatus::SlotDead as i32 => Message::Dead(s.slot),
            Some(Slot(s)) if s.status == pb::SlotStatus::SlotFinalized as i32 => {
                Message::Final(s.slot)
            }
            Some(Ping(_) | Pong(_) | Slot(_)) => continue,
            _ => break,
        };
        // Disconnect on overflow. The consumer drains this bounded prefix,
        // then reconciles the missing suffix from the finalized cursor.
        if send.try_send(msg).is_err() {
            break;
        }
    }
}

pub(super) struct Feed {
    pub rx: mpsc::Receiver<Message>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Feed {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) struct Endpoint {
    url: String,
    token: String,
}
impl Endpoint {
    #[cfg(test)]
    pub(super) fn local(url: String) -> Self {
        assert!(url.starts_with("http://127.0.0.1:"));
        Self {
            url,
            token: "test".into(),
        }
    }
    pub fn load() -> Result<Option<Self>, Error> {
        match (
            std::env::var("SOLANA_GRPC_ENDPOINT"),
            std::env::var("SOLANA_GRPC_TOKEN"),
        ) {
            (Err(std::env::VarError::NotPresent), Err(std::env::VarError::NotPresent)) => Ok(None),
            (Ok(url), Ok(token))
                if url.starts_with("https://")
                    && !url[8..].is_empty()
                    && !url[8..].contains(['@', '/', '?', '#'])
                    && !token.is_empty()
                    && token.is_ascii() =>
            {
                if cfg!(not(unix)) {
                    eprintln!("Yellowstone transport needs Unix, using finalized Solana polling");
                    return Ok(None);
                }
                Ok(Some(Self { url, token }))
            }
            _ => Err("invalid Solana gRPC configuration".into()),
        }
    }
    pub fn connect(&self, request: pb::SubscribeRequest, capacity: usize) -> Feed {
        let (send, rx) = mpsc::channel(capacity);
        let url = self.url.clone();
        let token = self.token.clone();
        let task = tokio::spawn(async move {
            #[cfg(unix)]
            {
                use yellowstone_grpc_client::{ClientTlsConfig, GeyserGrpcClient};
                let tls = url.starts_with("https://");
                let Ok(builder) = GeyserGrpcClient::build_from_shared(url)
                    .and_then(|b| b.x_token(Some(token)))
                    .and_then(|b| {
                        if tls {
                            b.tls_config(ClientTlsConfig::new().with_native_roots())
                        } else {
                            Ok(b)
                        }
                    })
                else {
                    return;
                };
                let Ok(mut client) = builder.max_decoding_message_size(16 << 20).connect().await
                else {
                    return;
                };
                let Ok((_sink, source)) = client.subscribe_with_request(Some(request)).await else {
                    return;
                };
                receive(source, send).await;
            }
            #[cfg(not(unix))]
            {
                // yellowstone-grpc-client imports UnixStream even for TCP.
                // Only loopback tests may use this unencrypted transport.
                if !cfg!(test) || !url.starts_with("http://127.0.0.1:") {
                    return;
                }
                let Ok(mut client) = pb::geyser_client::GeyserClient::connect(url).await else {
                    return;
                };
                let mut req =
                    yellowstone_grpc_proto::tonic::Request::new(tokio_stream::iter([request]));
                let Ok(token) = token.parse() else { return };
                req.metadata_mut().insert("x-token", token);
                let Ok(response) = client.subscribe(req).await else {
                    return;
                };
                receive(response.into_inner(), send).await;
            }
        });
        Feed { rx, task }
    }
}

fn instruction(index: u32, accounts: &[u8], data: &[u8]) -> Value {
    json!({"programIdIndex":index,"accounts":accounts,"data":base58(data)})
}
pub(super) fn transaction(t: pb::SubscribeUpdateTransactionInfo) -> Option<Value> {
    let tx = t.transaction?;
    let m = tx.message?;
    let meta = t.meta?;
    if t.signature.len() != 64 || tx.signatures.first() != Some(&t.signature) || meta.err.is_some()
    {
        return None;
    }
    let keys = |keys: Vec<Vec<u8>>| keys.into_iter().map(|k| base58(&k)).collect::<Vec<_>>();
    let instructions = m
        .instructions
        .into_iter()
        .map(|i| instruction(i.program_id_index, &i.accounts, &i.data))
        .collect::<Vec<_>>();
    let inner = meta
        .inner_instructions
        .into_iter()
        .map(|g| {
            json!({"index":g.index,"instructions":g.instructions.into_iter()
        .map(|i|instruction(i.program_id_index,&i.accounts,&i.data)).collect::<Vec<_>>() })
        })
        .collect::<Vec<_>>();
    Some(
        json!({"transaction":{"signatures":keys(tx.signatures),"message":{"accountKeys":keys(m.account_keys),"instructions":instructions}},
        "meta":{"err":null,"logMessages":(!meta.log_messages_none).then_some(meta.log_messages),
        "innerInstructions":(!meta.inner_instructions_none).then_some(inner),"loadedAddresses":{
        "writable":keys(meta.loaded_writable_addresses),"readonly":keys(meta.loaded_readonly_addresses)}}}),
    )
}
pub(super) fn block(b: pb::SubscribeUpdateBlock, programs: &Programs) -> Option<Block> {
    let mut block = Block::new(
        b.slot,
        b.parent_slot,
        &b.blockhash,
        &b.parent_blockhash,
        b.block_time?.timestamp.try_into().ok()?,
    )?;
    for t in b.transactions {
        if t.is_vote || t.meta.as_ref()?.err.is_some() {
            continue;
        }
        let index = i32::try_from(t.index).ok()?;
        block.push(transaction(t)?, programs, index)?;
    }
    for a in b.accounts {
        if a.pubkey.len() != 32 || a.owner.len() != 32 || a.data.len() > 10 << 20 {
            return None;
        }
        let key = base58(&a.pubkey);
        if block
            .accounts
            .get(&key)
            .is_none_or(|(version, _)| *version < a.write_version)
        {
            block.accounts.insert(
                key,
                (
                    a.write_version,
                    Account {
                        owner: base58(&a.owner),
                        lamports: a.lamports,
                        data: a.data,
                    },
                ),
            );
        }
    }
    Some(block)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn overflow_closes_subscription_for_replay() {
        let (send, mut rx) = mpsc::channel(1);
        let updates = (1..=3).map(|slot| {
            Ok::<_, ()>(pb::SubscribeUpdate {
                update_oneof: Some(pb::subscribe_update::UpdateOneof::Slot(
                    pb::SubscribeUpdateSlot {
                        slot,
                        status: pb::SlotStatus::SlotFinalized as i32,
                        ..Default::default()
                    },
                )),
                ..Default::default()
            })
        });
        receive(tokio_stream::iter(updates), send).await;
        assert!(matches!(rx.recv().await, Some(Message::Final(1))));
        assert!(rx.recv().await.is_none());
    }
}
