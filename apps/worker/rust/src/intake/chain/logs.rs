//! Header-verified EVM history. Read only complete pages and check every log against
//! the requested range, contract, topics and block hash before it reaches a writer.
use crate::intake::*;
use alloy_primitives::{Address, B256};
use invictus_protocols::{evm::Contract, uniswap::v3};
use invictus_providers::http::Client;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(in crate::intake) fn topic(contract: &Contract, name: &str) -> Result<String, Error> {
    contract
        .events()
        .map_err(|_| Error::InvalidConfig)?
        .iter()
        .find(|(_, event)| event.name == name)
        .map(|(hash, _)| format!("{hash:#x}"))
        .ok_or(Error::InvalidConfig)
}

fn quantity(value: &Value) -> Option<i64> {
    let hex = value.as_str()?.strip_prefix("0x")?;
    if hex.is_empty()
        || hex.len() > 16
        || hex.len() > 1 && hex.starts_with('0')
        || !hex.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    i64::from_str_radix(hex, 16)
        .ok()
        .filter(|n| *n <= 9_007_199_254_740_991)
}

#[derive(Clone, Copy)]
struct Header {
    number: i64,
    time: i64,
    hash: B256,
}
fn prefixed(value: &Value, n: usize) -> Option<&str> {
    let text = value.as_str()?;
    (text.len() == 2 + 2 * n
        && text
            .strip_prefix("0x")?
            .bytes()
            .all(|b| b.is_ascii_hexdigit()))
    .then_some(text)
}
pub(in crate::intake) fn height(value: &Value) -> Option<i64> {
    Some(parse_header(value, None)?.number)
}
fn parse_header(value: &Value, expected: Option<i64>) -> Option<Header> {
    let number = quantity(&value["number"])?;
    if expected.is_some_and(|e| e != number) {
        return None;
    }
    prefixed(&value["parentHash"], 32)?;
    prefixed(&value["logsBloom"], 256)?;
    Some(Header {
        number,
        time: quantity(&value["timestamp"])?,
        hash: prefixed(&value["hash"], 32)?.parse().ok()?,
    })
}

async fn first(
    at: i64,
    head: Header,
    mut time: impl AsyncFnMut(i64) -> Result<i64, Error>,
) -> Result<i64, Error> {
    if at > head.time {
        return Ok(head.number + 1);
    }
    let (mut lo, mut hi) = (0, head.number);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if time(mid).await? >= at {
            hi = mid
        } else {
            lo = mid + 1
        }
    }
    Ok(lo)
}

pub(in crate::intake) struct Log {
    pub block: i64,
    pub idx: i32,
    pub hash: B256,
    pub tx: B256,
    pub at: Option<i64>,
    pub topics: Vec<String>,
    pub data: String,
}

impl Log {
    pub(in crate::intake) fn parse(
        raw: &Value,
        address: Address,
        from: i64,
        to: i64,
        filters: &[Value],
    ) -> Option<Self> {
        let block = quantity(&raw["blockNumber"])?;
        quantity(&raw["transactionIndex"])?;
        if !(from..=to).contains(&block)
            || raw.get("removed").is_some_and(|r| r != false)
            || prefixed(&raw["address"], 20)?.parse::<Address>().ok()? != address
        {
            return None;
        }
        let topics = raw["topics"].as_array()?;
        if !(1..=4).contains(&topics.len()) || topics.len() < filters.len() {
            return None;
        }
        let mut values = Vec::new();
        for (idx, value) in topics.iter().enumerate() {
            let normalized = format!("{:#x}", prefixed(value, 32)?.parse::<B256>().ok()?);
            if let Some(filter) = filters.get(idx).filter(|f| !f.is_null())
                && !filter.as_array()?.iter().any(|n| n == &normalized)
            {
                return None;
            }
            values.push(normalized)
        }
        Some(Self {
            block,
            idx: i32::try_from(quantity(&raw["logIndex"])?).ok()?,
            hash: prefixed(&raw["blockHash"], 32)?.parse().ok()?,
            tx: prefixed(&raw["transactionHash"], 32)?.parse().ok()?,
            at: None,
            topics: values,
            data: raw["data"]
                .as_str()
                .filter(|s| {
                    s.len() <= 131074
                        && s.len().is_multiple_of(2)
                        && s.strip_prefix("0x")
                            .is_some_and(|hex| hex.bytes().all(|b| b.is_ascii_hexdigit()))
                })?
                .to_owned(),
        })
    }

    fn swap(&self) -> Option<replay::Swap> {
        let topics: Vec<_> = self.topics.iter().map(String::as_str).collect();
        let log = v3::POOL.decode(&topics, &self.data).ok()?;
        if log.name != "Swap" {
            return None;
        }
        let amount = |name: &str| Some(log.args.get(name)?.as_int()?.0.unsigned_abs().to_string());
        let price = log.args.get("sqrtPriceX96")?.as_uint()?.0;
        if price.is_zero() {
            return None;
        }
        Some(replay::Swap {
            block_number: self.block,
            event_index: self.idx,
            at_s: self.at?,
            amount0: amount("amount0")?,
            amount1: amount("amount1")?,
            sqrt_price: price.to_string(),
        })
    }
}

fn params(address: Address, from: i64, to: i64, filters: &[Value]) -> Value {
    json!([{"address":[format!("{address:#x}")],"topics":filters,
        "fromBlock":format!("0x{from:x}"),"toBlock":format!("0x{to:x}")}])
}

async fn read_headers(
    logs: &mut [Log],
    known: &mut BTreeMap<i64, Header>,
    concurrency: usize,
    read: impl AsyncFn(i64) -> Result<Header, Error>,
) -> Result<(), Error> {
    // One read per distinct block in this bounded page, including previously seen blocks:
    // an RPC fork must not be accepted just because it agrees with its own log hashes.
    let mut page = BTreeMap::new();
    let blocks: Vec<_> = logs
        .iter()
        .map(|log| log.block)
        .filter(|&n| page.insert(n, None).is_none())
        .collect();
    for chunk in blocks.chunks(concurrency.min(multicall::BACKFILL_CONCURRENCY)) {
        let reads = chunk.iter().map(|&n| Box::pin(read(n))).collect();
        for header in service::join(reads).await? {
            if known
                .get(&header.number)
                .is_some_and(|h| h.hash != header.hash)
            {
                return Err(Error::NotReady);
            }
            page.insert(header.number, Some(header));
        }
    }
    for log in logs {
        let header = page
            .get(&log.block)
            .copied()
            .flatten()
            .ok_or(Error::NotReady)?;
        if header.hash != log.hash {
            return Err(Error::NotReady);
        }
        log.at = Some(header.time);
    }
    for (n, h) in page {
        known.insert(n, h.ok_or(Error::NotReady)?);
        if known.len() > 256 {
            known.pop_first();
        }
    }
    Ok(())
}

pub(in crate::intake) struct Stream<'a> {
    rpc: multicall::Reader<'a>,
    headers: BTreeMap<i64, Header>,
    address: Address,
    step: i64,
    concurrency: usize,
    stop: &'a DrainCancellation,
    bytes: usize,
}

impl<'a> Stream<'a> {
    pub async fn open(
        endpoint: &'a multicall::Endpoint,
        client: &'a Client,
        address: Address,
        cfg: &Value,
        stop: &'a DrainCancellation,
    ) -> Result<Self, Error> {
        let step = i64::from(service::number(cfg, "blocks_per_read")?);
        let concurrency = service::number(cfg, "header_concurrency")? as usize;
        if !(1..=100000).contains(&step) || !(1..=32).contains(&concurrency) {
            return Err(Error::InvalidConfig);
        }
        Ok(Self {
            rpc: endpoint.verified(client, true).await?,
            address,
            headers: BTreeMap::new(),
            step,
            concurrency,
            stop,
            bytes: 0,
        })
    }
    fn check(&self) -> Result<(), Error> {
        if self.stop.stop_requested() {
            return Err(Error::NotReady);
        }
        Ok(())
    }
    async fn header(&mut self, n: Option<i64>) -> Result<Header, Error> {
        self.check()?;
        if let Some(held) = n.and_then(|key| self.headers.get(&key)) {
            return Ok(*held);
        }
        let tag = n.map_or_else(|| "latest".to_owned(), |block| format!("0x{block:x}"));
        let h = parse_header(&self.rpc.header(&tag).await?, n).ok_or(Error::NotReady)?;
        if self.headers.len() >= 256 {
            self.headers.pop_first();
        }
        self.headers.insert(h.number, h);
        Ok(h)
    }
    /// The last block at or before a time, which is not after the head. O(log height) headers.
    pub async fn at(&mut self, time: i64) -> Result<i64, Error> {
        let head = self.header(None).await?;
        let mut read = async |block| Ok(self.header(Some(block)).await?.time);
        Ok(first(time + 1, head, &mut read).await? - 1)
    }
    pub async fn head(&mut self) -> Result<i64, Error> {
        Ok(self.header(None).await?.number)
    }
    /// The contract's answer at one block; see `multicall::Reader::call`.
    pub async fn call(&self, data: &str, block: i64) -> Result<Option<Vec<u8>>, Error> {
        self.check()?;
        self.rpc.call(self.address, data, block).await
    }
    pub async fn pages(
        &mut self,
        mut from: i64,
        end: i64,
        filters: Vec<Value>,
    ) -> Result<Vec<Log>, Error> {
        let mut out = Vec::new();
        while from <= end {
            self.check()?;
            let to = end.min(from + self.step - 1);
            let rows = self
                .rpc
                .logs(params(self.address, from, to, &filters))
                .await?;
            let start = out.len();
            for row in rows
                .as_array()
                .filter(|a| a.len() <= 50000)
                .ok_or(Error::NotReady)?
            {
                let log =
                    Log::parse(row, self.address, from, to, &filters).ok_or(Error::NotReady)?;
                self.bytes = self.bytes.saturating_add(512 + log.data.len());
                if self.bytes > 64 << 20 {
                    return Err(Error::NotReady);
                }
                out.push(log)
            }
            drop(rows);
            let rpc = &self.rpc;
            let stop = self.stop;
            read_headers(
                &mut out[start..],
                &mut self.headers,
                self.concurrency,
                async |n| {
                    if stop.stop_requested() {
                        return Err(Error::NotReady);
                    }
                    let raw = rpc.header(&format!("0x{n:x}")).await?;
                    parse_header(&raw, Some(n)).ok_or(Error::NotReady)
                },
            )
            .await?;
            from = to + 1;
        }
        Ok(out)
    }

    async fn day(&mut self, from: i64, to: i64) -> Result<Vec<replay::Swap>, Error> {
        let head = self.header(None).await?;
        let mut time = async |block| Ok(self.header(Some(block)).await?.time);
        let start = first(from, head, &mut time).await?;
        let end = first(to, head, &mut time).await? - 1;
        let filter = topic(&v3::POOL, "Swap")?;
        let mut swaps = BTreeMap::new();
        for log in self.pages(start, end, vec![json!([filter])]).await? {
            let Some(swap) = log.swap() else { continue };
            if !(from..to).contains(&swap.at_s)
                || swaps.insert((log.block, log.idx), swap).is_some()
            {
                return Err(Error::NotReady);
            }
        }
        Ok(swaps.into_values().collect())
    }
}

pub(in crate::intake) async fn replay(
    queue: &Intake,
    job: &queue::Job,
    client: &Client,
    endpoints: &[multicall::Endpoint],
    times: (&Value, i64),
    stop: &DrainCancellation,
) -> Result<(), Error> {
    let (settings, now_ms) = times;
    let cfg = &settings["worker.pool_history"];
    let days = service::number(cfg, "replay_days")? as u32;
    queue
        .replay_history(
            job,
            now_ms as u64 / 1000,
            days,
            stop,
            async |pool, from, to| {
                let endpoint = endpoints
                    .iter()
                    .find(|e| pool["chain"] == e.chain)
                    .ok_or(Error::NotReady)?;
                let address = pool["poolKey"]["value"]
                    .as_str()
                    .and_then(|s| s.parse().ok())
                    .ok_or(Error::InvalidConfig)?;
                service::read_with_lease(queue, job, settings, async {
                    let mut stream = Stream::open(endpoint, client, address, cfg, stop).await?;
                    stream.day(from, to).await
                })
                .await?
            },
        )
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test(flavor = "current_thread")]
    async fn backfill_rechecks_distinct_headers_in_parallel() {
        use std::cell::{Cell, RefCell};
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/logs.json")).unwrap();
        let mut logs: Vec<_> = [0, 1, 0]
            .into_iter()
            .map(|i| {
                let raw = &fixture["logs"][i];
                Log::parse(
                    raw,
                    raw["address"].as_str().unwrap().parse().unwrap(),
                    7,
                    8,
                    &[],
                )
                .unwrap()
            })
            .collect();
        let current: BTreeMap<_, _> = logs
            .iter()
            .map(|log| {
                (
                    log.block,
                    Header {
                        number: log.block,
                        hash: log.hash,
                        time: log.block * 100,
                    },
                )
            })
            .collect();
        let mut known = BTreeMap::new();
        let calls = RefCell::new(Vec::new());
        let active = Cell::new(0);
        let peak = Cell::new(0);
        read_headers(&mut logs, &mut known, 2, async |n| {
            calls.borrow_mut().push(n);
            active.set(active.get() + 1);
            peak.set(peak.get().max(active.get()));
            tokio::task::yield_now().await;
            active.set(active.get() - 1);
            Ok(current[&n])
        })
        .await
        .unwrap();
        assert_eq!(json!(calls.into_inner()), fixture["headers"]);
        assert_eq!(json!(peak.get()), fixture["peak"]);
        let fork = Header {
            hash: B256::repeat_byte(1),
            ..current[&7]
        };
        logs[0].hash = fork.hash;
        assert!(
            read_headers(&mut logs[..1], &mut known, 2, async |_| Ok(fork))
                .await
                .is_err()
        );
        assert_eq!(known[&7].hash, current[&7].hash);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn typescript_header_bisection_and_replayed_amounts() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/logs.json")).unwrap();
        let head = Header {
            number: 10,
            time: 1000,
            hash: B256::ZERO,
        };
        for case in fixture["ranges"].as_array().unwrap() {
            let mut trace = vec![];
            let n = first(case["at"].as_i64().unwrap(), head, async |i| {
                trace.push(i);
                Ok(i * 100)
            })
            .await
            .unwrap();
            assert_eq!(json!(n), case["first"]);
            assert_eq!(json!(trace), case["trace"]);
        }
        let filters = [json!([topic(&v3::POOL, "Swap").unwrap()])];
        for (raw, expected) in fixture["logs"]
            .as_array()
            .unwrap()
            .iter()
            .zip(fixture["swaps"].as_array().unwrap())
        {
            let address = raw["address"].as_str().unwrap().parse().unwrap();
            assert_eq!(params(address, 7, 8, &filters), fixture["params"]);
            let mut log = Log::parse(raw, address, 7, 8, &filters).unwrap();
            log.at = Some(log.block * 100);
            let s = log.swap().unwrap();
            assert_eq!(
                json!([
                    s.at_s,
                    s.amount0,
                    s.amount1,
                    ((s.block_number << 32) + i64::from(s.event_index)).to_string()
                ]),
                *expected
            );
            let mut removed = raw.clone();
            removed["removed"] = json!(true);
            assert!(Log::parse(&removed, address, 7, 8, &filters).is_none());
            assert!(Log::parse(raw, address, 9, 10, &filters).is_none());
        }
    }
}
