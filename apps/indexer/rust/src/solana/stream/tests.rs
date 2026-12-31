use super::*;
use crate::solana::{
    depth::{Arrays, Seed},
    discovery::Observed,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_protocols::solana::{base58, from_base58};
use serde_json::Value;
use tokio::{net::TcpListener, sync::mpsc};
use tokio_stream::wrappers::{ReceiverStream, TcpListenerStream};
use tonic::{Request, Response, Status, Streaming};
use yellowstone_grpc_proto::prelude as pb;

const SLOT: u64 = 466555342;
struct AccountsReplay(BTreeMap<String, Account>);
impl AccountsReplay {
    fn new() -> Self {
        let cpmm: Value = serde_json::from_str(include_str!(
            "../../../../../../packages/protocols/tests/fixtures/raydium-cpmm-accounts.json"
        ))
        .unwrap();
        let mut accounts = BTreeMap::new();
        for (i, k) in ["pool", "config", "vault0", "vault1"]
            .into_iter()
            .enumerate()
        {
            let a = &cpmm["accounts"][i];
            accounts.insert(
                cpmm[k].as_str().unwrap().to_owned(),
                Account {
                    owner: a["owner"].as_str().unwrap().into(),
                    lamports: 1,
                    data: STANDARD.decode(a["data"].as_str().unwrap()).unwrap(),
                },
            );
        }
        let pool = &accounts[cpmm["pool"].as_str().unwrap()];
        for key in register::mints(pool).unwrap() {
            accounts.insert(
                key,
                Account {
                    owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA".into(),
                    lamports: 1,
                    data: vec![0; 82],
                },
            );
        }
        Self(accounts)
    }
}
impl Arrays for AccountsReplay {
    fn read(&mut self, _: &str, _: &[Seed]) -> Result<Vec<Option<Account>>, &'static str> {
        unreachable!()
    }
}
impl Finalized for AccountsReplay {
    fn signatures(
        &mut self,
        _: &str,
        _: Option<&str>,
        _: usize,
        _: Option<u64>,
    ) -> Result<Vec<Signature>, String> {
        unreachable!()
    }
    fn transaction(&mut self, _: &Pool, _: &Signature) -> Result<TxRead, String> {
        unreachable!()
    }
    fn block(&mut self, _: u64) -> Result<Option<BlockInfo>, String> {
        unreachable!()
    }
}
impl Reads for AccountsReplay {
    fn observe(&mut self, _: Variant, _: &[&Signature]) -> Result<Vec<Observed>, String> {
        unreachable!()
    }
    fn confirmed(&mut self, keys: &[String], min: Option<u64>) -> Result<Accounts, String> {
        assert!((1..=100).contains(&keys.len()));
        Ok(Accounts {
            slot: min.unwrap_or(SLOT) + 1,
            accounts: keys.iter().map(|k| self.0.get(k).cloned()).collect(),
        })
    }
}

fn message(slot: u64, count: u64) -> pb::SubscribeUpdateBlock {
    let cpmm: Value = serde_json::from_str(include_str!(
        "../../../../../../packages/protocols/tests/fixtures/raydium-cpmm-accounts.json"
    ))
    .unwrap();
    let pool = from_base58(cpmm["pool"].as_str().unwrap()).unwrap();
    let account = AccountsReplay::new().0.remove(&base58(&pool)).unwrap();
    let recorded: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let program = Variant::Cpmm.program().to_bytes().to_vec();
    let transactions = (0..count)
        .map(|index| {
            let mut signature = vec![0; 64];
            signature[..8].copy_from_slice(&slot.to_le_bytes());
            signature[8..16].copy_from_slice(&index.to_le_bytes());
            pb::SubscribeUpdateTransactionInfo {
                signature: signature.clone(),
                index,
                transaction: Some(pb::Transaction {
                    signatures: vec![signature],
                    message: Some(pb::Message {
                        account_keys: vec![program.clone(), pool.clone()],
                        instructions: vec![pb::CompiledInstruction {
                            program_id_index: 0,
                            accounts: vec![0, 0, 0, 1],
                            data: vec![143, 190, 90, 218, 196, 30, 51, 222],
                        }],
                        ..Default::default()
                    }),
                }),
                meta: Some(pb::TransactionStatusMeta {
                    log_messages: recorded[2].logs.clone().unwrap(),
                    ..Default::default()
                }),
                ..Default::default()
            }
        })
        .collect();
    pb::SubscribeUpdateBlock {
        slot,
        parent_slot: slot - 1,
        blockhash: base58(&[slot as u8; 32]),
        parent_blockhash: base58(&[(slot - 1) as u8; 32]),
        block_time: Some(pb::UnixTimestamp {
            timestamp: 1700000001,
        }),
        transactions,
        accounts: vec![pb::SubscribeUpdateAccountInfo {
            pubkey: pool,
            owner: program,
            data: account.data,
            lamports: 1,
            ..Default::default()
        }],
        ..Default::default()
    }
}

struct Server {
    times: mpsc::Sender<Instant>,
    messages: usize,
    rows: u64,
}
#[tonic::async_trait]
impl pb::geyser_server::Geyser for Server {
    type SubscribeStream = ReceiverStream<Result<pb::SubscribeUpdate, Status>>;
    type SubscribeDeshredStream = ReceiverStream<Result<pb::SubscribeUpdateDeshred, Status>>;
    type SubscribeGossipStream = ReceiverStream<Result<pb::SubscribeUpdateGossip, Status>>;
    async fn subscribe(
        &self,
        request: Request<Streaming<pb::SubscribeRequest>>,
    ) -> Result<Response<Self::SubscribeStream>, Status> {
        let filter = request.into_inner().message().await?.unwrap();
        assert_eq!(filter.from_slot, Some(SLOT));
        assert_eq!(
            filter.commitment,
            Some(pb::CommitmentLevel::Confirmed as i32)
        );
        assert!(
            filter.blocks["pools"]
                .account_include
                .contains(&Variant::Cpmm.program().to_string())
        );
        let (tx, rx) = mpsc::channel(4);
        let times = self.times.clone();
        let data = (0..self.messages)
            .map(|i| message(SLOT + i as u64, self.rows))
            .collect::<Vec<_>>();
        tokio::spawn(async move {
            let start = Instant::now();
            for (i, b) in data.into_iter().enumerate() {
                tokio::time::sleep_until(start + Duration::from_millis(i as u64 * 50)).await;
                if times.send(Instant::now()).await.is_err() {
                    break;
                }
                if tx
                    .send(Ok(pb::SubscribeUpdate {
                        update_oneof: Some(pb::subscribe_update::UpdateOneof::Block(b)),
                        ..Default::default()
                    }))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        });
        Ok(Response::new(ReceiverStream::new(rx)))
    }
    async fn subscribe_deshred(
        &self,
        _: Request<Streaming<pb::SubscribeDeshredRequest>>,
    ) -> Result<Response<Self::SubscribeDeshredStream>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn subscribe_gossip(
        &self,
        _: Request<pb::SubscribeGossipRequest>,
    ) -> Result<Response<Self::SubscribeGossipStream>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn subscribe_replay_info(
        &self,
        _: Request<pb::SubscribeReplayInfoRequest>,
    ) -> Result<Response<pb::SubscribeReplayInfoResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn ping(
        &self,
        _: Request<pb::PingRequest>,
    ) -> Result<Response<pb::PongResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn get_latest_blockhash(
        &self,
        _: Request<pb::GetLatestBlockhashRequest>,
    ) -> Result<Response<pb::GetLatestBlockhashResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn get_block_height(
        &self,
        _: Request<pb::GetBlockHeightRequest>,
    ) -> Result<Response<pb::GetBlockHeightResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn get_slot(
        &self,
        _: Request<pb::GetSlotRequest>,
    ) -> Result<Response<pb::GetSlotResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn is_blockhash_valid(
        &self,
        _: Request<pb::IsBlockhashValidRequest>,
    ) -> Result<Response<pb::IsBlockhashValidResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
    async fn get_version(
        &self,
        _: Request<pb::GetVersionRequest>,
    ) -> Result<Response<pb::GetVersionResponse>, Status> {
        Err(Status::unimplemented("subscription only"))
    }
}
async fn server(
    messages: usize,
    rows: u64,
    programs: &Programs,
) -> (
    wire::Feed,
    mpsc::Receiver<Instant>,
    tokio::task::JoinHandle<()>,
) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (times, rx) = mpsc::channel(messages);
    let service = pb::geyser_server::GeyserServer::new(Server {
        times,
        messages,
        rows,
    });
    let task = tokio::spawn(async move {
        tonic::transport::Server::builder()
            .add_service(service)
            .serve_with_incoming(TcpListenerStream::new(listener))
            .await
            .unwrap();
    });
    let endpoint = Endpoint::local(url);
    (
        endpoint.connect(wire::subscription(programs, &[], SLOT), 4),
        rx,
        task,
    )
}

#[tokio::test]
async fn grpc_delivers_recorded_cpmm_swap() {
    let program = Variant::Cpmm.program().to_string();
    let programs = Programs::from([(program.clone(), (Variant::Cpmm, 1))]);
    let (mut feed, _times, task) = server(1, 1, &programs).await;
    let Some(Message::Block(raw)) = tokio::time::timeout(Duration::from_secs(10), feed.rx.recv())
        .await
        .unwrap()
    else {
        panic!("no block")
    };
    let b = wire::block(*raw, &programs).unwrap();
    assert!(Block::parse(SLOT, &Value::Null, &programs).is_none());
    let group = &b.groups[&program];
    let keys = group[0].pools.keys().cloned().collect();
    let mut result = Outcome::default();
    let page = discovery::prepare(
        &mut AccountsReplay::new(),
        Variant::Cpmm,
        keys,
        b.slot,
        group,
        &mut result,
        Some(((b.hash, Some(b.time)), &Follower::new(1))),
    )
    .unwrap();
    assert!(result.refused.is_empty());
    assert_eq!(page.swaps.len(), 1);
    task.abort();
}

fn limits() -> Settings {
    let n = NonZeroUsize::MIN;
    Settings {
        cap: n,
        degraded_after: n,
        reduced: n,
        depth_ms: 60_000.try_into().unwrap(),
        max_arrays: n,
        page: n,
        pages: n,
        attempts: n,
        retry_ms: 1000.try_into().unwrap(),
    }
}
fn window() -> Window {
    Window {
        slots: 64,
        rows: 50000,
        timeout: Duration::from_secs(60),
        refresh: Duration::from_secs(30),
        poll: Duration::from_secs(1),
    }
}
async fn swaps(db: &mut PgConnection) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT to_jsonb(s)::text FROM market.swaps s ORDER BY block_number,tx_index,event_index",
    )
    .fetch_all(db)
    .await
    .unwrap()
}
fn replay(slot: u64, count: u64, programs: &Programs) -> Block {
    wire::block(message(slot, count), programs).unwrap()
}

#[tokio::test]
#[ignore = "run in an empty migrated container after the seed command"]
async fn confirmed_replay_and_rate() {
    use sqlx::postgres::PgConnectOptions;
    let config = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<PgConnectOptions>()
        .unwrap();
    assert!(matches!(config.get_host(), "127.0.0.1" | "localhost"));
    let name = config.get_database().unwrap().strip_prefix("t_").unwrap();
    assert!(name.len() == 32 && name.bytes().all(|b| b.is_ascii_hexdigit()));
    let mut db = PgConnection::connect_with(&config.options([("role", "indexer")]))
        .await
        .unwrap();
    let chain: i16 = sqlx::query_scalar(
        "SELECT chain_no FROM network.chains WHERE vm='svm' AND current_user='indexer'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert!(swaps(&mut db).await.is_empty());
    let mut rpc = AccountsReplay::new();
    let clock = Clock {
        now: &|| 1700000001000,
        owned: &|| true,
    };
    let mut writer = Writer::load(&mut db, chain, limits(), window())
        .await
        .unwrap();
    let programs = writer.programs.clone();
    // A finalized block registers the pool. Every subsequent row comes from
    // the public writer, including the account used by the crash recovery.
    writer
        .write(
            &mut db,
            &mut rpc,
            replay(SLOT - 1, 1, &programs),
            true,
            &clock,
        )
        .await
        .unwrap();
    let canonical = swaps(&mut db).await;
    assert_eq!(canonical.len(), 1);
    writer
        .write(&mut db, &mut rpc, replay(SLOT, 1, &programs), false, &clock)
        .await
        .unwrap();
    assert_eq!(swaps(&mut db).await.len(), 2);
    let heads: (i64, i64) =
        sqlx::query_as("SELECT latest_block,finalized_block FROM network.heads WHERE chain_no=$1")
            .bind(chain)
            .fetch_one(&mut db)
            .await
            .unwrap();
    assert_eq!(
        heads,
        (height(SLOT).unwrap(), height(SLOT - 1).unwrap()),
        "a confirmed block is not finalized"
    );
    drop(writer);
    let mut writer = Writer::load(&mut db, chain, limits(), window())
        .await
        .unwrap();
    assert_eq!((writer.root, writer.tip), (SLOT - 1, SLOT));
    let mut tx = db.begin().await.unwrap();
    writer
        .refresh(&mut tx, &mut rpc, writer.root + 1, writer.tip, &clock)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let state: i64 = sqlx::query_scalar("SELECT block_number FROM market.pool_state")
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(state, height(SLOT + 1).unwrap());
    let vault = rpc.0.values_mut().find(|a| a.data.len() == 165).unwrap();
    let amount = u64::from_le_bytes(vault.data[64..72].try_into().unwrap());
    vault.data[64..72].copy_from_slice(&(amount + 1).to_le_bytes());
    let state_sql = "SELECT (reserve0+reserve1)::text FROM market.pool_state";
    let prior: String = sqlx::query_scalar(state_sql)
        .fetch_one(&mut db)
        .await
        .unwrap();
    writer.undo(&mut db, &mut rpc, SLOT, &clock).await.unwrap();
    let current: String = sqlx::query_scalar(state_sql)
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(
        current.parse::<u128>().unwrap(),
        prior.parse::<u128>().unwrap() + 1
    );
    assert_eq!(swaps(&mut db).await, canonical);
    let mut fork = replay(SLOT, 1, &programs);
    fork.hash = [7; 32];
    fork.time += 180; // Only the displaced block closes the first full minute.
    let coverage = "SELECT EXISTS(SELECT FROM market.candle_coverage WHERE source='indexer')";
    writer
        .write(&mut db, &mut rpc, fork, false, &clock)
        .await
        .unwrap();
    assert!(
        sqlx::query_scalar::<_, bool>(coverage)
            .fetch_one(&mut db)
            .await
            .unwrap()
    );
    let canonical_hash = replay(SLOT, 1, &programs).hash;
    let parent = writer.root_hash;
    assert!(
        !writer
            .confirm(
                &mut db,
                &mut rpc,
                SLOT,
                canonical_hash,
                (&[7; 32], &parent),
                &clock
            )
            .await
            .unwrap()
    );
    assert_eq!(swaps(&mut db).await, canonical);
    assert!(
        !sqlx::query_scalar::<_, bool>(coverage)
            .fetch_one(&mut db)
            .await
            .unwrap()
    );
    let (mut feed, mut times, task) = server(20, 100, &programs).await;
    let mut latencies = Vec::new();
    let mut first = None;
    let mut elapsed = Duration::ZERO;
    while let Some(Message::Block(raw)) =
        tokio::time::timeout(Duration::from_secs(30), feed.rx.recv())
            .await
            .unwrap()
    {
        let sent = times.recv().await.unwrap();
        let b = wire::block(*raw, &programs).unwrap();
        writer
            .write(&mut db, &mut rpc, b, false, &clock)
            .await
            .unwrap();
        latencies.push(sent.elapsed().as_micros());
        elapsed = first.get_or_insert(sent).elapsed();
    }
    task.abort();
    latencies.sort_unstable();
    let rows = swaps(&mut db).await.len() - canonical.len();
    assert_eq!(rows, latencies.len() * 100);
    assert!(!latencies.is_empty());
    let p95 = latencies[(latencies.len() * 95).div_ceil(100) - 1];
    println!(
        "Solana gRPC offered=2000/s committed={rows}/2000 rows_per_second={} p95_us={p95} overflow={}",
        rows as u128 * 1_000_000 / elapsed.as_micros().max(1),
        rows < 2000
    );
    // The same confirmed transaction can be polled by signature and later
    // replayed in a full finalized block. Neither delivery emits another row.
    let before = swaps(&mut db).await;
    // Block replay already owns the swap cursor. AccountsReplay rejects any
    // per-pool signature or transaction call from the fallback account tail.
    for expected in [1, 0] {
        let (change, result) = writer
            .follower
            .poll_accounts(&mut db, &mut rpc, &writer.limits, clock.now, clock.owned)
            .await
            .unwrap();
        assert_eq!(change.changed.len(), expected);
        assert_eq!(result.swaps, 0);
    }
    let raw = message(SLOT, 100);
    let full = serde_json::json!({"parentSlot":raw.parent_slot,"blockhash":raw.blockhash,
        "previousBlockhash":raw.parent_blockhash,"blockTime":raw.block_time.unwrap().timestamp,
        "transactions":raw.transactions.into_iter().map(|t|wire::transaction(t).unwrap()).collect::<Vec<_>>()});
    let gap = Block::parse(SLOT, &full, &programs).unwrap();
    let program = Variant::Cpmm.program().to_string();
    let observed = &gap.groups[&program][0];
    let key = observed.pools.keys().next().unwrap();
    let mut checkpoint = crate::store::slots::Checkpoint::open(&mut db, chain, key)
        .await
        .unwrap();
    let mut result = Outcome::default();
    let mut scan = Scan {
        advance: Some(Signature {
            id: observed.tx.signature.clone(),
            slot: SLOT,
            failed: false,
        }),
        ..Default::default()
    };
    let prepared = discovery::prepare(
        &mut rpc,
        Variant::Cpmm,
        BTreeSet::from([key.clone()]),
        SLOT,
        std::slice::from_ref(observed),
        &mut result,
        Some(((gap.hash, Some(gap.time)), &writer.follower)),
    )
    .unwrap();
    scan.swaps = prepared.swaps;
    checkpoint
        .write(&mut db, &writer.follower.directory, &scan, None)
        .await
        .unwrap();
    writer
        .write(&mut db, &mut rpc, gap, true, &clock)
        .await
        .unwrap();
    assert_eq!(swaps(&mut db).await, before);
}
