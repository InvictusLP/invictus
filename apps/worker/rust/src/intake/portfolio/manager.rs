//! The events of followed Uniswap v3 positions, found without scanning the chain. A position's stored state changes
//! only in a block that holds one of its events, so bisecting the archive finds those blocks: about 25 reads for each,
//! and only their logs are fetched. A position back in exactly an earlier state between two reads hides what
//! happened in between; its accumulated fees make that rare.
use crate::intake::*;
use alloy_primitives::hex;
use invictus_protocols::uniswap::v3::POSITION_MANAGER;
use invictus_providers::http::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const EVENTS: [&str; 4] = [
    "Transfer",
    "IncreaseLiquidity",
    "DecreaseLiquidity",
    "Collect",
];
/// `positions(uint256)` and `ownerOf(uint256)`.
const STATE: [&str; 2] = ["0x99fbab88", "0x6352211e"];
/// Everything an event can change: the position's words after its nonce and operator, then its owner.
/// None before the mint and after the burn.
type State = Option<Vec<u8>>;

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

/// Both answers belong to one block. No code at the address answers with nothing, which is before any mint.
fn state(position: Option<Vec<u8>>, owner: Option<Vec<u8>>) -> Result<State, Error> {
    match (position, owner) {
        (None, None) => Ok(None),
        (Some(a), Some(b)) if a.is_empty() && b.is_empty() => Ok(None),
        (Some(a), Some(b)) if a.len() == 384 && b.len() == 32 && b[..12] == [0; 12] => {
            Ok(Some([&a[64..], &b[..]].concat()))
        }
        _ => Err(Error::NotReady),
    }
}
fn owner(state: &State) -> String {
    state
        .as_ref()
        .map_or_else(|| "0".repeat(40), |s| hex::encode(&s[s.len() - 20..]))
}

async fn probe(
    blocks: Vec<i64>,
    read: &impl AsyncFn(i64) -> Result<State, Error>,
) -> Result<BTreeMap<i64, State>, Error> {
    let reads = blocks
        .into_iter()
        .map(|n| Box::pin(async move { Ok((n, read(n).await?)) }))
        .collect();
    Ok(service::join(reads).await?.into_iter().collect())
}

struct Changes {
    blocks: BTreeSet<i64>,
    /// Every change up to this block is in `blocks`; it is the requested end unless the probes ran out.
    through: i64,
    owner: String,
}
/// The blocks in (from,to] that changed the state, oldest first. O(changes x log(to-from)) probes.
async fn changes(
    from: i64,
    to: i64,
    mut probes: usize,
    read: &impl AsyncFn(i64) -> Result<State, Error>,
) -> Result<Changes, Error> {
    // Nothing is minted at genesis.
    let mut ends = probe(if from == 0 { vec![to] } else { vec![from, to] }, read).await?;
    let last = ends.remove(&to).ok_or(Error::NotReady)?;
    let first = if from == to {
        last.clone()
    } else {
        ends.remove(&from).unwrap_or_default()
    };
    let owner = owner(&last);
    let mut blocks = BTreeSet::new();
    // The oldest span is on top, so running out of probes still leaves a complete prefix.
    let mut spans = vec![(from, first, to, last)];
    spans.retain(|(_, a, _, b)| a != b);
    while !spans.is_empty() && probes > 0 {
        let size = spans.len().min(multicall::BACKFILL_CONCURRENCY).min(probes);
        let batch = spans.split_off(spans.len() - size);
        probes -= size;
        let middle = |a: i64, b: i64| a + (b - a) / 2;
        let wanted = batch
            .iter()
            .filter(|(a, _, b, _)| b - a > 1)
            .map(|(a, _, b, _)| middle(*a, *b))
            .collect();
        let mut found = probe(wanted, read).await?;
        for (a, before, b, after) in batch {
            if b - a == 1 {
                blocks.insert(b);
                continue;
            }
            let n = middle(a, b);
            let at = found.remove(&n).ok_or(Error::NotReady)?;
            if at != after {
                spans.push((n, at.clone(), b, after));
            }
            if before != at {
                spans.push((a, before, n, at));
            }
        }
    }
    let through = spans.last().map_or(to, |s| s.0);
    blocks.retain(|&n| n <= through);
    Ok(Changes {
        blocks,
        through,
        owner,
    })
}

#[derive(Deserialize)]
struct Due {
    position_id: i64,
    position_ref: String,
    caip2: String,
    chain_no: i16,
    variant_id: i32,
    contract: String,
    block_number: i64,
    revision: i64,
    through_block: i64,
    logs: Vec<wallet::Log>,
    attempts: i32,
    lease: String,
}
/// Everyone the position was given to, in order.
fn receivers(logs: &[wallet::Log]) -> impl DoubleEndedIterator<Item = &str> {
    logs.iter().filter_map(|log| match &log.event {
        wallet::Event::Transfer { receiver, .. } => Some(receiver.as_str()),
        _ => None,
    })
}

struct History {
    logs: Vec<wallet::Log>,
    through: i64,
    complete: bool,
}

/// Extends the stored events up to `end`. `events` returns the manager's events of one block.
async fn extend(
    due: &Due,
    end: i64,
    probes: usize,
    read: &impl AsyncFn(i64) -> Result<State, Error>,
    mut events: impl AsyncFnMut(i64) -> Result<Vec<logs::Log>, Error>,
) -> Result<History, Error> {
    if end < due.through_block {
        return Err(Error::NotReady);
    }
    let mut logs = due.logs.clone();
    let changes = changes(due.through_block, end, probes, read).await?;
    for block in changes.blocks {
        let known = logs.len();
        for log in events(block).await? {
            let log = decode(log).ok_or(Error::NotReady)?;
            if log.position_ref == due.position_ref {
                logs.push(log);
            }
        }
        // The state changed here, so a provider that returns no event has not returned them all.
        if logs.len() == known {
            return Err(Error::NotReady);
        }
    }
    let complete = changes.through == end;
    if !wallet::ordered(&logs)
        || complete && receivers(&logs).next_back() != Some(changes.owner.as_str())
    {
        return Err(Error::NotReady);
    }
    Ok(History {
        logs,
        through: changes.through,
        complete,
    })
}

impl Intake {
    async fn due_history(&self, chains: &[&str], lease_s: i32) -> Result<Option<Due>, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        sqlx::query("SET LOCAL row_security=on")
            .execute(&mut *tx)
            .await?;
        let due: Option<String> = sqlx::query_scalar(include_str!("histories.sql"))
            .bind(chains)
            .bind(lease_s)
            .fetch_optional(&mut *tx)
            .await?;
        tx.commit().await?;
        due.map(|row| serde_json::from_str(&row).map_err(|_| Error::Storage))
            .transpose()
    }

    /// Stores the events and, once none is missing, what each follower held and moved. All of it or nothing.
    async fn keep_history(&self, due: &Due, history: &History) -> Result<(), Error> {
        let logs = serde_json::to_string(&history.logs).map_err(|_| Error::InvalidConfig)?;
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let held = sqlx::query(
            "UPDATE market.position_histories SET through_block=$3,logs=$4::jsonb,attempts=0,
               revision=coalesce($5,revision),due_at=now()+CASE WHEN $5 IS NULL THEN interval '0' ELSE interval '1 minute' END
             WHERE position_id=$1 AND due_at=$2::timestamptz",
        )
        .bind(due.position_id)
        .bind(&due.lease)
        .bind(history.through)
        .bind(&logs)
        .bind(history.complete.then_some(due.revision))
        .execute(&mut *tx)
        .await?;
        if held.rows_affected() == 0 {
            return Err(Error::ReceiptNotRecorded);
        }
        if history.complete {
            sqlx::query("SET LOCAL row_security=on")
                .execute(&mut *tx)
                .await?;
            // The present owner comes last: a principal's other wallet closes its holding before this one opens.
            let followed: Vec<String> = sqlx::query_scalar(
                "SELECT encode(address,'hex') FROM wallet.wallets WHERE vm='evm' AND removed_at IS NULL
                   AND address IN (SELECT decode(a,'hex') FROM unnest($1::text[]) a)
                 GROUP BY address ORDER BY encode(address,'hex')=$2,address",
            )
            .bind(receivers(&history.logs).collect::<Vec<_>>())
            .bind(receivers(&history.logs).next_back())
            .fetch_all(&mut *tx)
            .await?;
            for address in followed {
                wallet::record(&mut tx, &logs, &address, due.chain_no, due.variant_id).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }

    /// Gives the position back until `delay_s` from now.
    async fn postpone(&self, due: &Due, delay_s: i64, failed: bool) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        sqlx::query(
            "UPDATE market.position_histories SET due_at=now()+$3*interval '1 second',
               attempts=CASE WHEN $4 THEN attempts ELSE 0 END WHERE position_id=$1 AND due_at=$2::timestamptz",
        )
        .bind(due.position_id)
        .bind(&due.lease)
        .bind(delay_s)
        .bind(failed)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }
}

/// Reads one due position. False when none is due. `read` answers None while the chain has not yet settled the block
/// the position was last seen at.
async fn one(
    queue: &Intake,
    cfg: &Value,
    chains: &[&str],
    read: impl AsyncFnOnce(&Due) -> Result<Option<History>, Error>,
) -> Result<bool, Error> {
    let lease_s = service::number(cfg, "lease_s")?;
    let retry_s = i64::from(service::number(cfg, "retry_s")?);
    let Some(due) = queue.due_history(chains, lease_s).await? else {
        return Ok(false);
    };
    let limit = Duration::from_secs(lease_s as u64);
    let result = tokio::time::timeout(limit, read(&due))
        .await
        .unwrap_or(Err(Error::NotReady));
    let result = match result {
        Ok(Some(history)) => queue.keep_history(&due, &history).await,
        Ok(None) => {
            queue.postpone(&due, retry_s, false).await?;
            return Ok(true);
        }
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        let delay = (retry_s << due.attempts.clamp(1, 12) >> 1).min(3600);
        eprintln!(
            "invictus-worker: history of position {} (attempt {}): {error}",
            due.position_id, due.attempts
        );
        queue.postpone(&due, delay, true).await?;
        return Err(error);
    }
    Ok(true)
}

pub(in crate::intake) async fn pass(
    queue: &Intake,
    client: &Client,
    endpoints: &[multicall::Endpoint],
    settings: &Value,
    stop: &DrainCancellation,
) -> Result<bool, Error> {
    let cfg = &settings["worker.position_history"];
    let depth = i64::from(service::number(cfg, "depth")?);
    let probes = service::number(cfg, "probes")? as usize;
    let chains: Vec<_> = endpoints.iter().map(|e| e.chain).collect();
    let topics = EVENTS
        .iter()
        .map(|name| logs::topic(&POSITION_MANAGER, name))
        .collect::<Result<Vec<_>, _>>()?;
    one(queue, cfg, &chains, async |due| {
        let endpoint = endpoints
            .iter()
            .find(|e| e.chain == due.caip2)
            .ok_or(Error::NotReady)?;
        let manager = due.contract.parse().map_err(|_| Error::InvalidConfig)?;
        let pages = &settings["worker.wallet_backfill"];
        let mut stream = logs::Stream::open(endpoint, client, manager, pages, stop).await?;
        // Its own stream, since fetching logs borrows it mutably while the other answers probes.
        let mut blocks = logs::Stream::open(endpoint, client, manager, pages, stop).await?;
        let end = stream.head().await? - depth;
        if end < due.block_number {
            return Ok(None);
        }
        let stream = &stream;
        let [position, owner] = STATE.map(|call| format!("{call}{:0>64}", due.position_ref));
        let read = async |block| {
            state(
                stream.call(&position, block).await?,
                stream.call(&owner, block).await?,
            )
        };
        let events = async |block| blocks.pages(block, block, vec![json!(topics)]).await;
        extend(due, end, probes, &read, events).await.map(Some)
    })
    .await
}

#[cfg(test)]
mod tests;
