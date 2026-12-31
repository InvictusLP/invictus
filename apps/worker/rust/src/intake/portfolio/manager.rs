//! The events of followed v3 and Slipstream positions, found without scanning the chain. A position's stored state changes
//! only in a block that holds one of its events, so bisecting the archive finds those blocks: about 25 reads for each,
//! and only their logs are fetched. A position back in exactly an earlier state between two reads hides what
//! happened in between; its accumulated fees make that rare.
use super::ledger;
use crate::intake::*;
use alloy_primitives::{U256, hex};
use invictus_protocols::uniswap::v3::POSITION_MANAGER;
use invictus_providers::http::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

mod v4;

const EVENTS: [&str; 4] = [
    "Transfer",
    "IncreaseLiquidity",
    "DecreaseLiquidity",
    "Collect",
];
/// `positions(uint256)` and `ownerOf(uint256)`.
const STATE: [&str; 2] = ["0x99fbab88", "0x6352211e"];
/// `slot0()`, whose first word is the pool's price.
const SLOT0: &str = "0x3850c7bd";
/// Everything an event can change: the position's words after its nonce and operator, then its owner.
/// None before the mint and after the burn.
type State = Option<Vec<u8>>;

fn decode(log: logs::Log) -> Option<ledger::Log> {
    let topics: Vec<_> = log.topics.iter().map(String::as_str).collect();
    let event = POSITION_MANAGER.decode(&topics, &log.data).ok()?;
    let number = |key: &str| Some(event.args.get(key)?.as_uint()?.0);
    let address = |key: &str| Some(hex::encode(event.args.get(key)?.as_address()?));
    let mut position_ref = format!("{:x}", number("tokenId")?);
    if !position_ref.len().is_multiple_of(2) {
        position_ref.insert(0, '0');
    }
    let event = match event.name.as_str() {
        "Transfer" => ledger::Event::Transfer {
            sender: address("from")?,
            receiver: address("to")?,
        },
        name => {
            let a0 = number("amount0")?.to_string();
            let a1 = number("amount1")?.to_string();
            match name {
                "IncreaseLiquidity" | "DecreaseLiquidity" => {
                    let l = number("liquidity")?.to_string();
                    if name == "IncreaseLiquidity" {
                        ledger::Event::IncreaseLiquidity { l, a0, a1 }
                    } else {
                        ledger::Event::DecreaseLiquidity { l, a0, a1 }
                    }
                }
                "Collect" => ledger::Event::Collect { a0, a1 },
                _ => return None,
            }
        }
    };
    Some(ledger::Log {
        position_ref,
        event,
        block: log.block,
        idx: log.idx,
        tx: hex::encode(log.tx),
        at_s: log.at?,
        rates: None,
        gas: None,
    })
}

/// The events of one position among a block's.
fn own(logs: Vec<logs::Log>, position_ref: &str) -> Result<Vec<ledger::Log>, Error> {
    let mut out = vec![];
    for log in logs {
        let log = decode(log).ok_or(Error::NotReady)?;
        if log.position_ref == position_ref {
            out.push(log);
        }
    }
    Ok(out)
}

/// One position's part of a transaction's fee: the same for each that it moved. None when the fee is not known.
fn share(
    receipt: &logs::Receipt,
    usd: Option<&str>,
    decimals: Option<u8>,
) -> Result<Option<ledger::Gas>, Error> {
    let mut moved = BTreeSet::new();
    for name in &EVENTS[1..] {
        let topic = logs::topic(&POSITION_MANAGER, name)?;
        for log in &receipt.topics {
            if log.first() == Some(&topic) {
                moved.insert(log.get(1).ok_or(Error::NotReady)?);
            }
        }
    }
    // The receipt is of a transaction that moved this one, so an empty one is not whole.
    if moved.is_empty() {
        return Err(Error::NotReady);
    }
    Ok(gas(receipt, moved.len(), usd, decimals))
}
fn gas(
    receipt: &logs::Receipt,
    positions: usize,
    usd: Option<&str>,
    decimals: Option<u8>,
) -> Option<ledger::Gas> {
    receipt.fee.map(|fee| {
        let units = (fee / U256::from(positions)).to_string();
        ledger::Gas {
            payer: hex::encode(receipt.payer),
            usd: usd
                .zip(decimals)
                .and_then(|(usd, decimals)| ledger::fed(&units, usd, decimals)),
            units,
        }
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
    contract: String,
    pool: String,
    v4: Option<v4::Pool>,
    /// Per token and then for the gas coin: what its feed is named by, and its decimals.
    slugs: [Option<String>; 3],
    decimals: [Option<u8>; 3],
    block_number: i64,
    revision: i64,
    through_block: i64,
    logs: Vec<ledger::Log>,
    attempts: i32,
    lease: String,
}
/// Everyone the position was given to, in order.
fn receivers(logs: &[ledger::Log]) -> impl DoubleEndedIterator<Item = &str> {
    logs.iter().filter_map(|log| match &log.event {
        ledger::Event::Transfer { receiver, .. } => Some(receiver.as_str()),
        _ => None,
    })
}

struct History {
    logs: Vec<ledger::Log>,
    through: i64,
    complete: bool,
}

/// Extends the stored events up to `end`. `events` returns the position's events of one block.
async fn extend(
    due: &Due,
    end: i64,
    probes: usize,
    read: &impl AsyncFn(i64) -> Result<State, Error>,
    mut events: impl AsyncFnMut(i64) -> Result<Vec<ledger::Log>, Error>,
) -> Result<History, Error> {
    if end < due.through_block {
        return Err(Error::NotReady);
    }
    let mut logs = due.logs.clone();
    let changes = changes(due.through_block, end, probes, read).await?;
    for block in changes.blocks {
        let found = events(block).await?;
        // The state changed here, so a provider that returns no event has not returned them all.
        if found.is_empty() {
            return Err(Error::NotReady);
        }
        logs.extend(found);
    }
    let complete = changes.through == end;
    if !ledger::ordered(&logs)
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
            let decimals = due.decimals[0].zip(due.decimals[1]).map(|(a, b)| [a, b]);
            for address in &followed {
                let held = ledger::holdings(&history.logs, address, decimals)
                    .ok_or(Error::InvalidConfig)?;
                let held = serde_json::to_string(&held).map_err(|_| Error::InvalidConfig)?;
                for statement in [
                    include_str!("holdings.sql"),
                    include_str!("moves.sql"),
                    include_str!("results.sql"),
                ] {
                    sqlx::query(statement)
                        .bind(&held)
                        .bind(address)
                        .bind(due.position_id)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            // Another position of the same principal may be stored at the same time: the second one waits here, and its
            // sums then see the first.
            for statement in [
                "SELECT pg_advisory_xact_lock(hashtextextended('portfolio.totals:'||principal_id,0)) FROM (
                   SELECT DISTINCT principal_id FROM wallet.wallets WHERE vm='evm' AND removed_at IS NULL
                     AND address IN (SELECT decode(a,'hex') FROM unnest($1::text[]) a) ORDER BY principal_id) o",
                include_str!("rollup.sql"),
            ] {
                sqlx::query(statement)
                    .bind(&followed)
                    .execute(&mut *tx)
                    .await?;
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

/// What the tokens were worth at the end of a block: the pool's own price there, and each token's dollar feed at that
/// time. The ledger is never rewritten, so a provider that does not answer fails the read; only a feed without a
/// fresh answer leaves a token without a price.
struct Market<'a> {
    feeds: market::oracle::Feeds,
    client: &'a Client,
    endpoints: &'a [multicall::Endpoint],
    cfg: &'a Value,
    stop: &'a DrainCancellation,
    /// One stream per feed, opened when first needed.
    streams: BTreeMap<String, logs::Stream<'a>>,
}
impl<'a> Market<'a> {
    async fn usd(&mut self, slug: &str, at: i64) -> Result<Option<String>, Error> {
        let Some((chain, address)) = self.feeds.of(slug) else {
            return Ok(None);
        };
        if !self.streams.contains_key(slug) {
            let endpoint = self
                .endpoints
                .iter()
                .find(|e| e.chain == chain)
                .ok_or(Error::NotReady)?;
            let address = address.parse().map_err(|_| Error::InvalidConfig)?;
            let stream =
                logs::Stream::open(endpoint, self.client, address, self.cfg, self.stop).await?;
            self.streams.insert(slug.into(), stream);
        }
        let stream = self.streams.get_mut(slug).ok_or(Error::NotReady)?;
        let block = stream.at(at).await?;
        let round = stream.call(market::oracle::ROUND, block).await?;
        Ok(self.feeds.units(slug, round, at))
    }

    async fn rates(
        &mut self,
        pool: &logs::Stream<'_>,
        price: &str,
        slugs: &[Option<String>],
        block: i64,
        at: i64,
    ) -> Result<ledger::Rates, Error> {
        let slot = pool.call(price, block).await?.ok_or(Error::NotReady)?;
        let sqrt = slot.get(..32).ok_or(Error::NotReady)?;
        let mut usd = [None, None];
        for (slug, usd) in slugs.iter().zip(&mut usd) {
            if let Some(slug) = slug {
                *usd = self.usd(slug, at).await?;
            }
        }
        Ok(ledger::Rates {
            sqrt: U256::from_be_slice(sqrt).to_string(),
            usd,
        })
    }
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
        let address = due.v4.as_ref().map_or(&due.pool, |v| &v.view);
        let pool = address.parse().map_err(|_| Error::InvalidConfig)?;
        let pool = logs::Stream::open(endpoint, client, pool, pages, stop).await?;
        let mut market = Market {
            feeds: market::oracle::Feeds::new()?,
            client,
            endpoints,
            cfg: pages,
            stop,
            streams: BTreeMap::new(),
        };
        // A move is valued once, so its tokens' decimals have to be known first.
        let fed = due.slugs[..ledger::GAS]
            .iter()
            .flatten()
            .any(|s| market.feeds.of(s).is_some());
        if fed && due.decimals[..ledger::GAS].contains(&None) {
            return Err(Error::NotReady);
        }
        if let Some(v4) = &due.v4 {
            let manager = v4.manager.parse().map_err(|_| Error::InvalidConfig)?;
            let mut core = logs::Stream::open(endpoint, client, manager, pages, stop).await?;
            return v4::history(
                due,
                v4,
                (&stream, &mut blocks, &pool, &mut core),
                &mut market,
                end,
                probes,
            )
            .await
            .map(Some);
        }
        let stream = &stream;
        let [position, owner] = STATE.map(|call| format!("{call}{:0>64}", due.position_ref));
        let read = async |block| {
            state(
                stream.call(&position, block).await?,
                stream.call(&owner, block).await?,
            )
        };
        let events = async |block| {
            let page = blocks.pages(block, block, vec![json!(topics)]).await?;
            let mut own = own(page, &due.position_ref)?;
            if let Some(at) = own.iter().find(|log| log.moves()).map(|log| log.at_s) {
                let rates = market
                    .rates(&pool, SLOT0, &due.slugs[..ledger::GAS], block, at)
                    .await?;
                for log in own.iter_mut().filter(|log| log.moves()) {
                    log.rates = Some(rates.clone());
                }
                let coin = match &due.slugs[ledger::GAS] {
                    Some(slug) => market.usd(slug, at).await?,
                    None => None,
                };
                let mut paid = String::new();
                for log in own.iter_mut().filter(|log| log.moves()) {
                    if log.tx != paid {
                        paid.clone_from(&log.tx);
                        let tx = log.tx.parse().map_err(|_| Error::InvalidConfig)?;
                        let receipt = stream.receipt(tx, block).await?;
                        log.gas = share(&receipt, coin.as_deref(), due.decimals[ledger::GAS])?;
                    }
                }
            }
            Ok(own)
        };
        extend(due, end, probes, &read, events).await.map(Some)
    })
    .await
}

#[cfg(test)]
mod tests;
