//! The transport supplies bounded RPC responses. Every answer is checked
//! before accepting an endpoint, including on single-block hash rereads.
use crate::{
    batch::Position,
    follow::{self, Header, Link, Range, Span},
    fork::{Block, Hash},
};
use alloy_primitives::{Address, hex, keccak256};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    num::{NonZeroU64, NonZeroUsize},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Unavailable,
    Invalid,
    /// The answer, or the gas it needs, is more than the node gives.
    TooLarge,
    /// The node answers logs of fewer blocks only.
    TooWide,
}
type Result<T> = std::result::Result<T, Failure>;
use Failure::*;
#[cfg(feature = "live-store")]
pub(crate) mod budget;
pub(crate) mod config;
mod getters;
mod range;
#[cfg(feature = "live-store")]
pub(crate) use range::MAX_LOGS;
mod verify;
pub use config::{Plan, plan};
#[cfg(feature = "live-store")]
pub(crate) use verify::{Call, address, ask};
pub use verify::{Identity, Limits, Resolution};
pub trait Endpoint {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value>;
    fn checked<T>(
        &mut self,
        method: &str,
        params: &Value,
        parse: impl Fn(&Value) -> Result<T>,
    ) -> Result<T> {
        self.call(method, params).and_then(|v| parse(&v))
    }
    fn checked_batch<T>(
        &mut self,
        method: &str,
        inputs: &[Value],
        parse: impl Fn(usize, &Value) -> Result<T>,
    ) -> Result<Vec<T>> {
        inputs
            .iter()
            .enumerate()
            .map(|(i, p)| self.checked(method, p, |v| parse(i, v)))
            .collect()
    }
}
#[cfg(feature = "live-store")]
pub(crate) type ReceiptEvents = Vec<(Address, Vec<Hash>)>;
#[cfg(feature = "live-store")]
fn receipt_events(v: &Value, tx: Hash) -> Result<Option<ReceiptEvents>> {
    let (Some(logs), Some(status), Some(height), Some(id)) = (
        v["logs"].as_array(),
        v.get("status"),
        v.get("blockNumber"),
        v.get("transactionHash"),
    ) else {
        return Ok(None);
    };
    let status = quantity(status)?;
    if status > 1
        || status == 0 && !logs.is_empty()
        || logs.len() > MAX_LOGS
        || bytes::<32>(id)? != tx
    {
        return Err(Invalid);
    }
    let mut seen = BTreeSet::new();
    let mut events = vec![];
    for log in logs {
        if log["blockHash"] != v["blockHash"]
            || &log["blockNumber"] != height
            || bytes::<32>(&log["transactionHash"])? != tx
            || log.get("removed").is_some_and(|b| b != false)
            || !seen.insert(quantity(&log["logIndex"])?)
        {
            return Err(Invalid);
        }
        let topics = log["topics"]
            .as_array()
            .filter(|t| t.len() <= 4)
            .ok_or(Invalid)?;
        events.push((
            Address::from(bytes::<20>(&log["address"])?),
            topics.iter().map(bytes).collect::<Result<_>>()?,
        ));
    }
    Ok(Some(events))
}
pub(crate) struct ReceiptBlock {
    pub hash: Hash,
    #[cfg(feature = "live-store")]
    pub height: Option<u64>,
    #[cfg(feature = "live-store")]
    pub events: Option<ReceiptEvents>,
}
pub struct Source<E> {
    sparse: bool,
    endpoints: Vec<E>,
    topics: BTreeSet<Hash>,
    bits: Vec<[usize; 3]>,
    span: Span,
    last_head: Option<Block>,
    capacity: NonZeroUsize,
    order: VecDeque<u64>,
    ring: BTreeMap<u64, Full>,
    /// Emitters not followed for now, and whether they failed to answer.
    rejected: BTreeMap<Address, bool>,
    expiry: VecDeque<(Address, u64)>,
    /// Pools per field read, once the node gave too little gas for more.
    group: Option<NonZeroUsize>,
}
#[derive(Debug, Clone)]
pub struct Log {
    pub emitter: Address,
    pub topics: Vec<Hash>,
    pub data: Vec<u8>,
    pub at: Position,
}
#[derive(Debug)]
pub enum Read {
    Idle,
    Fork,
    Ready { tip: Block, logs: Vec<Log> },
}
#[derive(Clone, Copy)]
struct Full {
    header: Header,
    bloom: [u8; 256],
}
fn raw(v: &Value) -> Result<&str> {
    let s = v.as_str().ok_or(Invalid)?;
    s.strip_prefix("0x")
        .or_else(|| s.strip_prefix("0X"))
        .ok_or(Invalid)
}
fn quantity(v: &Value) -> Result<u64> {
    let s = raw(v)?;
    if s.is_empty()
        || s.len() > 14
        || s.len() > 1 && s.starts_with('0')
        || !s.bytes().all(|x| x.is_ascii_hexdigit())
    {
        return Err(Invalid);
    }
    u64::from_str_radix(s, 16)
        .ok()
        .filter(|n| *n < 1 << 53)
        .ok_or(Invalid)
}
fn bytes<const N: usize>(v: &Value) -> Result<[u8; N]> {
    let s = raw(v)?;
    if s.len() != N * 2 {
        return Err(Invalid);
    }
    hex::decode_to_array(s).map_err(|_| Invalid)
}
fn header(v: &Value, expected: Option<u64>) -> Result<Full> {
    let height = quantity(&v["number"])?;
    if expected.is_some_and(|n| height != n) {
        return Err(Invalid);
    }
    Ok(Full {
        header: Header {
            block: Block {
                height,
                hash: bytes(&v["hash"])?,
            },
            parent: bytes(&v["parentHash"])?,
            time_ms: quantity(&v["timestamp"])?
                .checked_mul(1000)
                .ok_or(Invalid)?,
        },
        bloom: bytes(&v["logsBloom"])?,
    })
}
fn request<E: Endpoint, T>(
    endpoints: &mut [E],
    method: &str,
    params: Value,
    parse: impl Fn(&Value) -> Result<T>,
) -> Result<T> {
    let mut last = Unavailable;
    for e in endpoints {
        match e.checked(method, &params, &parse) {
            Ok(t) => return Ok(t),
            Err(e @ (TooLarge | TooWide)) => return Err(e),
            Err(e) => last = e,
        }
    }
    Err(last)
}
fn parse_logs(v: &Value, topics: &BTreeSet<Hash>, headers: &[Full]) -> Result<Vec<Log>> {
    let items = v.as_array().ok_or(Invalid)?;
    if items.len() >= 10_000 {
        return Err(TooLarge);
    }
    items
        .iter()
        .map(|item| log(item, topics, headers))
        .collect()
}
fn log(v: &Value, topics: &BTreeSet<Hash>, headers: &[Full]) -> Result<Log> {
    let height = quantity(&v["blockNumber"])?;
    let offset = height
        .checked_sub(headers.first().ok_or(Invalid)?.header.block.height)
        .ok_or(Invalid)?;
    let h = headers
        .get(usize::try_from(offset).map_err(|_| Invalid)?)
        .ok_or(Invalid)?
        .header;
    decode(v, topics, h.block, h.time_ms)
}
fn decode(v: &Value, topics: &BTreeSet<Hash>, block: Block, time_ms: u64) -> Result<Log> {
    let entries = v["topics"].as_array().ok_or(Invalid)?;
    if !(1..=4).contains(&entries.len())
        || bytes::<32>(&v["blockHash"])? != block.hash
        || v.get("removed").is_some_and(|v| v != false)
    {
        return Err(Invalid);
    }
    let values = entries
        .iter()
        .map(bytes::<32>)
        .collect::<Result<Vec<_>>>()?;
    if !topics.contains(&values[0]) {
        return Err(Invalid);
    }
    let data = raw(&v["data"])?;
    if data.len() > 131072 || !data.len().is_multiple_of(2) {
        return Err(Invalid);
    }
    Ok(Log {
        emitter: Address::from(bytes::<20>(&v["address"])?),
        topics: values,
        data: hex::decode(data).map_err(|_| Invalid)?,
        at: Position {
            height: block.height,
            block_hash: block.hash,
            time_ms,
            tx: bytes(&v["transactionHash"])?,
            index: quantity(&v["logIndex"])?.try_into().map_err(|_| Invalid)?,
            tx_index: quantity(&v["transactionIndex"])?
                .try_into()
                .map_err(|_| Invalid)?,
        },
    })
}
impl<E: Endpoint> Source<E> {
    pub fn new(
        endpoints: Vec<E>,
        topics: BTreeSet<Hash>,
        max: u64,
        ring: NonZeroUsize,
    ) -> Result<Self> {
        if endpoints.is_empty() || topics.is_empty() {
            return Err(Invalid);
        }
        let bits = topics
            .iter()
            .map(|t| {
                let hash = keccak256(t);
                [0, 2, 4].map(|i| usize::from(u16::from_be_bytes([hash[i], hash[i + 1]])) & 2047)
            })
            .collect();
        Ok(Self {
            sparse: false,
            endpoints,
            topics,
            bits,
            span: Span::new(max, ring.get() as u64).map_err(|_| Invalid)?,
            last_head: None,
            capacity: ring,
            order: VecDeque::new(),
            ring: BTreeMap::new(),
            rejected: BTreeMap::new(),
            expiry: VecDeque::new(),
            group: None,
        })
    }
    fn block(&mut self, n: Option<u64>) -> Result<Full> {
        let tag = n.map_or_else(|| "latest".into(), |n| format!("{n:#x}"));
        let full = request(
            &mut self.endpoints,
            "eth_getBlockByNumber",
            json!([tag, false]),
            |v| header(v, n),
        )?;
        self.remember(full);
        Ok(full)
    }
    fn headers(&mut self, from: u64, to: u64) -> Result<Vec<Full>> {
        let mut headers = (from..=to)
            .map(|n| self.ring.get(&n).copied())
            .collect::<Vec<_>>();
        let missing = (from..=to)
            .zip(&headers)
            .filter_map(|(n, h)| h.is_none().then_some(n))
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            let params = missing
                .iter()
                .map(|n| json!([format!("{n:#x}"), false]))
                .collect::<Vec<_>>();
            let values = self.many("eth_getBlockByNumber", &params, |i, v| {
                header(v, Some(missing[i]))
            })?;
            for (n, full) in missing.into_iter().zip(values) {
                if full.header.block.height != n {
                    return Err(Invalid);
                }
                headers[(n - from) as usize] = Some(full);
                self.remember(full);
            }
        }
        headers.into_iter().map(|h| h.ok_or(Invalid)).collect()
    }
    fn remember(&mut self, full: Full) {
        let n = full.header.block.height;
        if self.ring.insert(n, full).is_some() {
            self.order.retain(|&x| x != n);
        }
        self.order.push_back(n);
        if self.order.len() > self.capacity.get()
            && let Some(old) = self.order.pop_front()
        {
            self.ring.remove(&old);
        }
    }
    pub fn forget_from(&mut self, from: u64) {
        self.order.retain(|&n| n < from);
        self.ring.retain(|&n, _| n < from);
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn reset(&mut self) {
        self.forget_from(0);
        self.last_head = None;
        self.span.reset();
        self.group = None;
        self.rejected.clear();
        self.expiry.clear();
    }
    pub fn fresh_header(&mut self, height: u64) -> Result<Header> {
        Ok(self.block(Some(height))?.header)
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn confirm_page(
        &mut self,
        other: &Source<impl Endpoint>,
        range: Range,
        logs: &[Log],
        tip: Block,
    ) -> Result<bool> {
        if range.from != range.to {
            return Ok(false);
        }
        let full = self.block(Some(range.from))?;
        let params =
            other.filter(json!({"blockHash":hex::encode_prefixed(full.header.block.hash)}));
        let live = request(&mut self.endpoints, "eth_getLogs", params, |v| {
            parse_logs(v, &other.topics, &[full])
        })?;
        let matches = live.len() == logs.len()
            && live.iter().zip(logs).all(|(a, b)| {
                a.at.tx == b.at.tx
                    && a.at.index == b.at.index
                    && a.at.block_hash == b.at.block_hash
                    && a.emitter == b.emitter
                    && a.topics == b.topics
                    && a.data == b.data
            });
        Ok(matches
            && (!logs.is_empty() || !other.hit(&full))
            && self.fresh_header(tip.height)?.block == tip)
    }
    fn many<T>(
        &mut self,
        method: &str,
        params: &[Value],
        parse: impl Fn(usize, &Value) -> Result<T>,
    ) -> Result<Vec<T>> {
        if params.is_empty() {
            return Ok(vec![]);
        }
        let mut last = Unavailable;
        for endpoint in &mut self.endpoints {
            match endpoint.checked_batch(method, params, &parse) {
                Ok(results) if results.len() == params.len() => return Ok(results),
                Ok(_) => last = Invalid,
                Err(e @ (TooLarge | TooWide)) => return Err(e),
                Err(error) => last = error,
            }
        }
        Err(last)
    }
    pub fn receipt_block(&mut self, tx: Hash) -> Result<Option<Hash>> {
        self.receipt_blocks(&[tx])?.pop().ok_or(Invalid)
    }
    pub fn receipt_blocks(&mut self, txs: &[Hash]) -> Result<Vec<Option<Hash>>> {
        Ok(self
            .receipt_evidence(txs)?
            .into_iter()
            .map(|r| r.map(|b| b.hash))
            .collect())
    }
    pub(crate) fn receipt_evidence(&mut self, txs: &[Hash]) -> Result<Vec<Option<ReceiptBlock>>> {
        let params = txs
            .iter()
            .map(|tx| json!([hex::encode_prefixed(tx)]))
            .collect::<Vec<_>>();
        self.many("eth_getTransactionReceipt", &params, |i, v| {
            if v.is_null() {
                Ok(None)
            } else {
                if let Some(tx) = v.get("transactionHash")
                    && bytes::<32>(tx)? != txs[i]
                {
                    return Err(Invalid);
                }
                Ok(Some(ReceiptBlock {
                    hash: bytes(&v["blockHash"])?,
                    #[cfg(feature = "live-store")]
                    height: v.get("blockNumber").map(quantity).transpose()?,
                    #[cfg(feature = "live-store")]
                    events: receipt_events(v, txs[i])?,
                }))
            }
        })
    }
    /// Always fetch independently, even on a retry following a reorg.
    pub fn audit_logs(&mut self, range: Range) -> Result<Vec<Log>> {
        if range.from > range.to || range.to - range.from >= self.capacity.get() as u64 {
            return Err(Invalid);
        }
        self.forget_from(range.from);
        if self.sparse {
            let tip = self.block(Some(range.to))?;
            let result = self.range_logs(range, tip, None);
            if matches!(result, Err(TooLarge)) {
                self.span.observed(true, 0);
            }
            return result.map(|(logs, _)| logs);
        }
        let headers = self.headers(range.from, range.to)?;
        let mut logs = vec![];
        self.logs(&headers, &mut logs)?;
        Ok(logs)
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn time_ms(&self, tip: Block) -> Option<u64> {
        self.ring
            .get(&tip.height)
            .filter(|b| b.header.block == tip)
            .map(|b| b.header.time_ms)
    }
    pub fn last_head(&self) -> Option<u64> {
        self.last_head.map(|b| b.height)
    }
    #[cfg(feature = "live-store")]
    pub(crate) fn audit_span(&self, limit: NonZeroU64) -> NonZeroU64 {
        NonZeroU64::new(self.span.get()).map_or(limit, |span| span.min(limit))
    }
    /// The log range the node holds this source to, if it refused a wider one.
    #[cfg(feature = "live-store")]
    pub(crate) fn limit(&self) -> Option<u64> {
        self.span.limit()
    }
    pub fn head(&mut self) -> Result<Block> {
        Ok(self.block(None)?.header.block)
    }
    pub fn at(&mut self, n: u64) -> Result<Block> {
        Ok(self.block(Some(n))?.header.block)
    }
    fn hit(&self, b: &Full) -> bool {
        self.bits.iter().any(|bits| {
            bits.iter()
                .all(|&i| b.bloom[255 - (i >> 3)] & (1 << (i & 7)) != 0)
        })
    }
    fn filter(&self, mut filter: Value) -> Value {
        filter["topics"] = json!([self
            .topics
            .iter()
            .map(hex::encode_prefixed)
            .collect::<Vec<_>>()]);
        json!([filter])
    }
    fn logs(&mut self, headers: &[Full], out: &mut Vec<Log>) -> Result<bool> {
        let start = headers.first().ok_or(Invalid)?.header.block;
        let end = headers.last().ok_or(Invalid)?.header.block;
        let params=self.filter(json!({"fromBlock":format!("{:#x}",start.height),"toBlock":format!("{:#x}",end.height)}));
        let result = request(&mut self.endpoints, "eth_getLogs", params, |v| {
            parse_logs(v, &self.topics, headers)
        });
        match result {
            Ok(logs) => {
                out.extend(logs);
                Ok(false)
            }
            Err(TooLarge | TooWide) if headers.len() > 1 => {
                let (a, b) = headers.split_at(headers.len().div_ceil(2));
                self.logs(a, out)?;
                self.logs(b, out)?;
                Ok(true)
            }
            Err(e) => Err(e),
        }
    }
    /// One head poll per wake. O(span + logs log logs) with bounded batches.
    /// A shorter head never authorizes a rewind.
    pub fn read(&mut self, cp: Block, margin: u64, step: u64) -> Result<Read> {
        let head = self.block(None)?;
        let high = head.header.block.height;
        // Defer a regression for one poll. The next range still has to prove
        // its cursor, even if the previous high-water mark was spurious.
        let previous = self.last_head.replace(head.header.block);
        if self.sparse && previous.is_some_and(|b| high < b.height) {
            return Ok(Read::Idle);
        }
        let Some(range @ Range { from, to }) = follow::next(
            Some(cp.height),
            high,
            margin,
            NonZeroU64::new(self.span.get()).ok_or(Invalid)?,
        ) else {
            return Ok(Read::Idle);
        };
        if self.sparse {
            let cursor = self.block(Some(cp.height))?;
            let end = if to == high {
                head
            } else {
                self.block(Some(to))?
            };
            if cursor.header.block != cp {
                self.forget_from(0);
                let ancestor = self.ancestor(end, cp.height)?;
                if ancestor.header.block != cursor.header.block {
                    return Err(Invalid);
                }
                self.remember(ancestor);
                return Ok(Read::Fork);
            }
            let mut prefix = range;
            let mut tip = end;
            loop {
                match self.range_logs(prefix, tip, Some(cursor)) {
                    Err(TooLarge) if prefix.from < prefix.to => {
                        prefix.to = prefix.from.midpoint(prefix.to);
                        tip = self.block(Some(prefix.to))?;
                    }
                    result => {
                        let (logs, split) = result?;
                        self.span.observed(split || prefix != range, step);
                        return Ok(Read::Ready {
                            tip: tip.header.block,
                            logs,
                        });
                    }
                }
            }
        }
        let headers = self.headers(from, to)?;
        let chain = headers.iter().map(|b| b.header).collect::<Vec<_>>();
        let tip = match range.link(cp, &chain) {
            Ok(Link::Extend(tip)) => tip,
            other => {
                self.forget_from(from);
                return if other.is_err() {
                    Err(Invalid)
                } else {
                    Ok(Read::Fork)
                };
            }
        };
        let hits: Vec<_> = headers.iter().filter(|b| self.hit(b)).collect();
        let mut logs = vec![];
        if !hits.is_empty() {
            let split = self.logs(&headers, &mut logs)?;
            let last = logs.iter().map(|l| l.at.height).max();
            let tail = hits
                .into_iter()
                .filter(|b| last.is_none_or(|n| b.header.block.height > n))
                .collect::<Vec<_>>();
            let params = tail
                .iter()
                .map(|b| {
                    self.filter(json!({"blockHash":hex::encode_prefixed(b.header.block.hash)}))
                })
                .collect::<Vec<_>>();
            let topics = self.topics.clone();
            for part in self.many("eth_getLogs", &params, |i, v| {
                parse_logs(v, &topics, std::slice::from_ref(tail[i]))
            })? {
                logs.extend(part)
            }
            self.span.observed(split, step);
            logs.sort_by_key(|l| l.at.revision());
        }
        Ok(Read::Ready { tip, logs })
    }
}
