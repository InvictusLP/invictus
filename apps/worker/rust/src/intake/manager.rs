//! Two scans of transfers identify the touched position tokens. Subsequent filtered
//! reads start at the first touch and overlap those transfers by design.
use super::*;
use alloy_primitives::{Address, hex};
use invictus_carbon_events::uniswap::v3::POSITION_MANAGER;
use invictus_providers::http::Client;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

fn decode(log: logs::Log) -> Option<wallet::Log> {
    let topics: Vec<_> = log.topics.iter().map(String::as_str).collect();
    let event = POSITION_MANAGER.decode(&topics, &log.data).ok()?;
    let number = |key: &str| Some(event.args.get(key)?.as_uint()?.0);
    let address = |key: &str| Some(hex::encode(event.args.get(key)?.as_address()?));
    let mut position_ref = format!("{:x}", number("tokenId")?);
    if !position_ref.len().is_multiple_of(2) {
        position_ref.insert(0, '0');
    }
    let event = match event.name.as_str() {
        "Transfer" => wallet::Event::Transfer {
            sender: address("from")?,
            receiver: address("to")?,
        },
        name => {
            let a0 = number("amount0")?.to_string();
            let a1 = number("amount1")?.to_string();
            match name {
                "IncreaseLiquidity" => wallet::Event::IncreaseLiquidity { a0, a1 },
                "DecreaseLiquidity" => wallet::Event::DecreaseLiquidity { a0, a1 },
                "Collect" => wallet::Event::Collect { a0, a1 },
                _ => return None,
            }
        }
    };
    Some(wallet::Log {
        position_ref,
        event,
        block: log.block,
        idx: log.idx,
        tx: hex::encode(log.tx),
        at_s: log.at?,
    })
}

async fn history(
    wallet: Address,
    start: i64,
    head: i64,
    tokens: usize,
    mut pages: impl AsyncFnMut(i64, i64, Vec<Value>) -> Result<Vec<logs::Log>, Error>,
) -> Result<Vec<wallet::Log>, Error> {
    if !(0..=9_007_199_254_740_991).contains(&start) || !(1..=32).contains(&tokens) {
        return Err(Error::InvalidConfig);
    }
    let transfer = logs::topic(&POSITION_MANAGER, "Transfer")?;
    let me = json!([format!("0x{:0>64}", hex::encode(wallet))]);
    let mut raw = pages(start, head, vec![json!([transfer]), me.clone()]).await?;
    raw.extend(pages(start, head, vec![json!([transfer]), Value::Null, me]).await?);
    let Some(first) = raw.iter().map(|l| l.block).min() else {
        return Ok(Vec::new());
    };
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for log in &raw {
        let id = log.topics.get(3).ok_or(Error::NotReady)?;
        if seen.insert(id.clone()) {
            ids.push(id.clone());
        }
    }
    let events = ["IncreaseLiquidity", "DecreaseLiquidity", "Collect"]
        .map(|name| logs::topic(&POSITION_MANAGER, name))
        .into_iter()
        .collect::<Result<Vec<_>, _>>()?;
    for group in ids.chunks(tokens) {
        raw.extend(pages(first, head, vec![json!(events), json!(group)]).await?);
        raw.extend(
            pages(
                first,
                head,
                vec![json!([transfer]), Value::Null, Value::Null, json!(group)],
            )
            .await?,
        );
    }
    let mut ordered = BTreeMap::new();
    for log in raw {
        let entry = decode(log).ok_or(Error::NotReady)?;
        ordered.insert((entry.block, entry.idx), entry);
    }
    Ok(ordered.into_values().collect())
}

pub(super) async fn run(
    queue: &Intake,
    job: &queue::Job,
    client: &Client,
    endpoints: &[multicall::Endpoint],
    settings: &Value,
    stop: &DrainCancellation,
) -> Result<(), Error> {
    let address = wallet::address(job)?;
    let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM wallet.wallets WHERE vm='evm' AND address=decode($1,'hex') AND removed_at IS NULL)")
        .bind(&address).fetch_one(&queue.pool).await?;
    if !active {
        return queue.backfill(job, &[]).await;
    }
    let account = address.parse().map_err(|_| Error::InvalidConfig)?;
    let cfg = &settings["worker.wallet_backfill"];
    let step = i64::from(service::number(cfg, "blocks_per_read")?);
    let tokens = service::number(cfg, "tokens_per_query")? as usize;
    let managers:Vec<(i16,String,i32,i64,String)>=sqlx::query_as(
        "SELECT d.chain_no,ch.caip2,d.variant_id::integer,c.start_block::bigint,encode(c.address,'hex')
         FROM dex.contracts c JOIN dex.deployments d ON d.deployment_id=c.deployment_id
         JOIN dex.variants v ON v.variant_id=d.variant_id JOIN dex.protocols p ON p.protocol_id=v.protocol_id
         JOIN network.chains ch ON ch.chain_no=d.chain_no AND ch.enabled
         WHERE c.role='position_manager' AND p.slug='uniswap' AND v.slug='v3' AND c.start_block IS NOT NULL"
    ).fetch_all(&queue.pool).await?;
    let mut chains = Vec::new();
    for (chain_no, caip2, variant_id, start, contract) in managers {
        let Some(endpoint) = endpoints.iter().find(|e| e.chain == caip2) else {
            continue;
        };
        if stop.stop_requested() {
            return Err(Error::NotReady);
        }
        let manager = contract.parse().map_err(|_| Error::InvalidConfig)?;
        let logs = service::read_with_lease(queue, job, settings, async {
            Some(
                async {
                    let mut stream =
                        logs::Stream::open(endpoint, client, manager, step, stop).await?;
                    let head = stream.head().await?;
                    history(account, start, head, tokens, async |a, b, f| {
                        stream.pages(a, b, f).await
                    })
                    .await
                }
                .await,
            )
        })
        .await
        .ok_or(Error::ReceiptNotRecorded)??;
        chains.push(wallet::Chain {
            chain_no,
            variant_id,
            logs,
        });
    }
    if chains.is_empty() {
        return Err(Error::NotReady);
    }
    queue.backfill(job, &chains).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(flavor = "current_thread")]
    async fn typescript_transfer_filters_and_overlapping_manager_events() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/manager.json")).unwrap();
        let manager = fixture["address"].as_str().unwrap().parse().unwrap();
        let account = fixture["account"].as_str().unwrap().parse().unwrap();
        let mut requests = vec![];
        let rows = history(account, 1, 6, 2, async |mut from, end, filters| {
            let mut raw = vec![];
            while from <= end {
                let to = end.min(from + 2);
                requests.push(json!([from, to, filters]));
                for row in fixture["logs"].as_array().unwrap() {
                    if let Some(mut log) = logs::Log::parse(row, manager, from, to, &filters) {
                        log.at = Some(log.block * 100);
                        raw.push(log);
                    }
                }
                from = to + 1;
            }
            Ok(raw)
        })
        .await
        .unwrap();
        assert_eq!(json!(requests), fixture["requests"]);
        let mut actual = json!(rows);
        for row in actual.as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("at_s");
        }
        assert_eq!(actual, fixture["expected"]);
    }
}
