//! Bounded Multicall3 state reads. Faults of one request may split a batch;
//! provider outages and malformed replies never count as missing token fields.
use crate::intake::*;
use alloy_primitives::{Address, B256, hex};
use invictus_providers::http::{Client, Error as FetchError};
use refresh::{Limits, Member};
use serde_json::{Value, json};
use std::env;

const MULTICALL: &str = "0xcA11bde05977b3631167028862bE2a173976CA11";
const TIERS: [&str; 4] = ["PRIMARY", "SECONDARY", "FREE", "OFFICIAL"];
pub(in crate::intake) const BACKFILL_CONCURRENCY: usize = 4;
const BACKFILL_TIERS: [&str; 2] = ["PRIMARY", "SECONDARY"];
const CHAINS: [(&str, &str); 6] = [
    ("eip155:1", "ETHEREUM"),
    ("eip155:8453", "BASE"),
    ("eip155:56", "BSC"),
    ("eip155:5042", "ARC"),
    ("eip155:999", "HYPEREVM"),
    ("eip155:4663", "ROBINHOOD"),
];

pub struct Endpoint {
    pub chain: &'static str,
    id: u64,
    urls: Vec<String>,
    backfill_count: usize,
    backfill: tokio::sync::Semaphore,
}

impl Endpoint {
    pub fn configured() -> Result<Vec<Self>, Error> {
        let mut endpoints = Vec::new();
        for (chain, slug) in CHAINS {
            let mut urls = Vec::new();
            let mut backfill_count = 0;
            for tier in TIERS {
                let raw = match env::var(format!("RPC_{slug}_{tier}")) {
                    Err(env::VarError::NotPresent) => continue,
                    Err(_) => return Err(Error::InvalidConfig),
                    Ok(raw) if raw.is_empty() => continue,
                    Ok(raw) => raw,
                };
                let url = url::Url::parse(&raw).map_err(|_| Error::InvalidConfig)?;
                if raw.len() > 2048
                    || url.scheme() != "https"
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.domain().is_none()
                    || url.port_or_known_default() != Some(443)
                {
                    return Err(Error::InvalidConfig);
                }
                if BACKFILL_TIERS.contains(&tier) {
                    backfill_count += 1;
                }
                urls.push(raw)
            }
            if !urls.is_empty() {
                let id = chain[7..].parse().map_err(|_| Error::InvalidConfig)?;
                endpoints.push(Self {
                    chain,
                    id,
                    urls,
                    backfill_count,
                    backfill: tokio::sync::Semaphore::new(BACKFILL_CONCURRENCY),
                });
            }
        }
        Ok(endpoints)
    }

    pub(in crate::intake) async fn tokens(
        &self,
        client: &Client,
        addresses: Vec<[u8; 20]>,
        limits: Limits,
    ) -> Option<Vec<[Option<Vec<u8>>; 3]>> {
        let members = addresses
            .into_iter()
            .flat_map(|address| {
                token_facts::SELECTORS.map(|selector| Member {
                    target: hex::encode_prefixed(address),
                    call_data: hex::encode_prefixed(selector),
                })
            })
            .collect();
        let mut answers = self.read(client, members, limits, None).await?.into_iter();
        let mut groups = Vec::new();
        while let Some(name) = answers.next() {
            groups.push([name, answers.next()?, answers.next()?])
        }
        Some(groups)
    }

    pub(in crate::intake) async fn fees(
        &self,
        client: &Client,
        calls: Vec<fees::Call>,
        limits: Limits,
    ) -> Option<Vec<Option<[u8; 32]>>> {
        let members = calls
            .into_iter()
            .map(|call| Member {
                target: hex::encode_prefixed(call.factory),
                call_data: hex::encode_prefixed(call.data),
            })
            .collect();
        Some(
            self.read(client, members, limits, None)
                .await?
                .into_iter()
                .map(|word| word?.try_into().ok())
                .collect(),
        )
    }

    /// Read the head once and pin every chunk (including failover) to that block.
    pub async fn refresh(
        &self,
        client: &Client,
        queue: &Intake,
        env: &str,
        now_ms: i64,
        stop: &DrainCancellation,
        cache: &mut impl Cache,
    ) -> Result<(), Error> {
        service::refresh_pass(
            queue,
            env,
            self.chain,
            now_ms,
            stop,
            cache,
            async |calls, limits| {
                let reader = self.verified(client, false).await.ok()?;
                let block = logs::height(&reader.header("latest").await.ok()?)?;
                let answers = self.read(client, calls, limits, Some(block)).await?;
                Some(refresh::Page { block, answers })
            },
        )
        .await
    }

    /// Each page stays on a verified chain. A failover starts again at the first chunk.
    pub async fn read(
        &self,
        client: &Client,
        calls: Vec<Member>,
        limits: Limits,
        block: Option<i64>,
    ) -> Option<Vec<Option<Vec<u8>>>> {
        if calls.len() > 10000
            || limits.max_members == 0
            || limits.max_members > 1000
            || limits.gas_per_member <= 0
            || block.is_some_and(|b| b < 0)
        {
            return None;
        }
        for url in &self.urls {
            let Ok(chain) = rpc(client, url, "eth_chainId", json!([])).await else {
                continue;
            };
            if chain != format!("0x{:x}", self.id) {
                continue;
            }
            let mut pending = vec![calls.as_slice()];
            let mut answers = Vec::with_capacity(calls.len());
            while let Some(batch) = pending.pop() {
                if batch.is_empty() {
                    continue;
                }
                if batch.len() <= limits.max_members {
                    let params = encode(batch, limits, block)?;
                    match rpc(client, url, "eth_call", params).await {
                        Ok(body) => {
                            let Some(decoded) = decode(&body, batch.len(), limits.max_return_bytes)
                            else {
                                break;
                            };
                            answers.extend(decoded);
                            continue;
                        }
                        Err(Fault::Unavailable) => break,
                        Err(Fault::Request | Fault::Reverted) if batch.len() == 1 => {
                            answers.push(None);
                            continue;
                        }
                        Err(Fault::Request | Fault::Reverted) => {}
                    }
                }
                let (a, b) = batch.split_at(batch.len().div_ceil(2));
                pending.push(b);
                pending.push(a);
            }
            if answers.len() == calls.len() {
                return Some(answers);
            }
        }
        None
    }
}

#[derive(Debug, PartialEq)]
pub(in crate::intake) enum Fault {
    Request,
    /// The contract itself refused the call, so its answer is known.
    Reverted,
    Unavailable,
}
fn result(body: &[u8]) -> Result<Value, Fault> {
    let v: Value = serde_json::from_slice(body).map_err(|_| Fault::Unavailable)?;
    if v["jsonrpc"] != "2.0" || v["id"] != 1 {
        return Err(Fault::Unavailable);
    }
    if let Some(error) = v.get("error") {
        if !error["code"].is_number() {
            return Err(Fault::Unavailable);
        }
        let text = error["message"]
            .as_str()
            .ok_or(Fault::Unavailable)?
            .to_ascii_lowercase();
        if error["code"] == 3 || text.contains("revert") {
            return Err(Fault::Reverted);
        }
        if matches!(error["code"].as_i64(), Some(-32600 | -32602 | -32700))
            || ["out of gas", "gas required exceeds"]
                .iter()
                .any(|s| text.contains(s))
        {
            return Err(Fault::Request);
        }
        return Err(Fault::Unavailable);
    }
    v.get("result")
        .filter(|v| !v.is_null())
        .cloned()
        .ok_or(Fault::Unavailable)
}

async fn rpc(client: &Client, url: &str, method: &str, params: Value) -> Result<String, Fault> {
    rpc_value(client, url, method, params)
        .await?
        .as_str()
        .map(str::to_owned)
        .ok_or(Fault::Unavailable)
}

impl Endpoint {
    pub(in crate::intake) async fn verified<'a>(
        &'a self,
        client: &'a Client,
        backfill: bool,
    ) -> Result<Reader<'a>, Error> {
        let urls = if backfill {
            &self.urls[..self.backfill_count]
        } else {
            &self.urls
        };
        let limit = backfill.then_some(&self.backfill);
        for url in urls {
            let reader = Reader { client, url, limit };
            let _permit = reader.permit().await?;
            if rpc(client, url, "eth_chainId", json!([]))
                .await
                .is_ok_and(|s| s == format!("0x{:x}", self.id))
            {
                return Ok(reader);
            }
        }
        Err(Error::NotReady)
    }
}

pub(in crate::intake) struct Reader<'a> {
    client: &'a Client,
    url: &'a str,
    limit: Option<&'a tokio::sync::Semaphore>,
}

fn header_params(block: &str) -> Value {
    json!([block, false])
}

impl<'a> Reader<'a> {
    async fn permit(&self) -> Result<Option<tokio::sync::SemaphorePermit<'a>>, Error> {
        match self.limit {
            Some(limit) => Ok(Some(limit.acquire().await.map_err(|_| Error::NotReady)?)),
            None => Ok(None),
        }
    }
    pub(in crate::intake) async fn header(&self, block: &str) -> Result<Value, Error> {
        let _permit = self.permit().await?;
        rpc_value(
            self.client,
            self.url,
            "eth_getBlockByNumber",
            header_params(block),
        )
        .await
        .map_err(|_| Error::NotReady)
    }
    /// A contract's answer at one block, or None when it reverts. A provider that cannot answer is never None.
    pub(in crate::intake) async fn call(
        &self,
        to: Address,
        data: &str,
        block: i64,
    ) -> Result<Option<Vec<u8>>, Error> {
        let _permit = self.permit().await?;
        let params = json!([{"to":format!("{to:#x}"),"data":data},format!("0x{block:x}")]);
        match rpc(self.client, self.url, "eth_call", params).await {
            Ok(body) => hex::decode(body.strip_prefix("0x").ok_or(Error::NotReady)?)
                .map(Some)
                .map_err(|_| Error::NotReady),
            Err(Fault::Reverted) => Ok(None),
            Err(_) => Err(Error::NotReady),
        }
    }
    pub(in crate::intake) async fn receipt(&self, tx: B256) -> Result<Value, Error> {
        let _permit = self.permit().await?;
        let params = json!([format!("{tx:#x}")]);
        rpc_value(self.client, self.url, "eth_getTransactionReceipt", params)
            .await
            .map_err(|_| Error::NotReady)
    }
    pub(in crate::intake) async fn logs(&self, params: Value) -> Result<Value, Error> {
        let _permit = self.permit().await?;
        rpc_value(self.client, self.url, "eth_getLogs", params)
            .await
            .map_err(|_| Error::NotReady)
    }
}

pub(in crate::intake) async fn rpc_value(
    client: &Client,
    url: &str,
    method: &str,
    params: Value,
) -> Result<Value, Fault> {
    let mut req = providers::request(url, &["application/json"], 64 << 20);
    req.timeout = Duration::from_secs(12);
    req.max_redirects = 0;
    req.headers
        .push(("content-type".into(), "application/json".into()));
    req.body = Some(json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string());
    match client.guarded_fetch(req).await {
        Ok(response) if response.status == 413 => Err(Fault::Request),
        Ok(response) if (200..300).contains(&response.status) => result(&response.body),
        Err(FetchError::TooLarge) => Err(Fault::Request),
        _ => Err(Fault::Unavailable),
    }
}

// aggregate3((address,bool,bytes)[]). All variable offsets start at the tuple array head.
fn encode(calls: &[Member], s: Limits, block: Option<i64>) -> Option<Value> {
    use std::fmt::Write;
    let mut data = format!("0x82ad56cb{:064x}{:064x}", 32, calls.len());
    let mut tail = String::new();
    for member in calls {
        let address = member.target.parse::<Address>().ok()?;
        let bytes = member.call_data.strip_prefix("0x")?;
        if bytes.len() > 136
            || bytes.len() % 2 != 0
            || !bytes.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return None;
        }
        write!(data, "{:064x}", 32 * calls.len() + tail.len() / 2).ok()?;
        write!(
            tail,
            "{:0>64}{:064x}{:064x}{:064x}",
            hex::encode(address),
            1,
            96,
            bytes.len() / 2
        )
        .ok()?;
        tail.push_str(bytes);
        tail.extend(std::iter::repeat_n('0', (64 - bytes.len() % 64) % 64));
    }
    data.push_str(&tail);
    let gas = format!("0x{:x}", calls.len() as u64 * s.gas_per_member as u64);
    Some(
        json!([{"to":MULTICALL,"data":data,"gas":gas},block.map_or_else(||"latest".into(),|n|format!("0x{n:x}"))]),
    )
}

fn decode(body: &str, count: usize, max: usize) -> Option<Vec<Option<Vec<u8>>>> {
    let bytes = hex::decode(body.strip_prefix("0x")?).ok()?;
    let word =
        |offset: usize| token_facts::word(bytes.get(offset..)?).filter(|n| *n <= bytes.len());
    let base = word(0)?;
    if word(base)? != count || count > bytes.len() / 32 {
        return None;
    }
    let head = base + 32;
    let mut budget = bytes.len();
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let tuple = head + word(head + 32 * i)?;
        let success = word(tuple)?;
        if success > 1 {
            return None;
        }
        let offset = tuple + word(tuple + 32)?;
        let len = word(offset)?;
        budget = budget.checked_sub(len)?;
        let data = bytes.get(offset + 32..offset + 32 + len)?;
        out.push((success == 1 && len <= max).then(|| data.to_vec()));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backfill_tiers_match_typescript() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/logs.json")).unwrap();
        assert_eq!(fixture["parallel"], BACKFILL_CONCURRENCY);
        let tiers: Vec<_> = BACKFILL_TIERS
            .iter()
            .map(|tier| tier.to_ascii_lowercase())
            .collect();
        assert_eq!(json!(tiers), fixture["backfill"]);
    }

    #[test]
    fn viem_requests_and_per_member_failures() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/multicall.json")).unwrap();
        let limits: Limits = serde_json::from_value(fixture["limits"].clone()).unwrap();
        let members: Vec<Member> = serde_json::from_value(fixture["members"].clone()).unwrap();
        let pinned = &fixture["pinned"];
        let block = logs::height(&pinned["header"]).unwrap();
        assert_eq!(json!(block), pinned["block"]);
        assert_eq!(
            json!([
                ["eth_getBlockByNumber", header_params("latest")],
                ["eth_call", encode(&members, limits, Some(block)).unwrap()]
            ]),
            pinned["calls"]
        );
        let mut damaged = pinned["header"].clone();
        damaged["logsBloom"] = json!("0x");
        assert_eq!(logs::height(&damaged), None);
        for row in fixture["rows"].as_array().unwrap() {
            assert_eq!(
                encode(&members, limits, row["block"].as_i64()).unwrap(),
                row["request"]
            );
            let body = row["response"].as_str().unwrap();
            let answers = decode(body, 3, 32).unwrap();
            assert_eq!(
                json!(
                    answers
                        .into_iter()
                        .map(|a| a.map(hex::encode_prefixed))
                        .collect::<Vec<_>>()
                ),
                row["results"]
            );
            assert!(decode(body, 2, 32).is_none());
            assert!(decode(&body[..128], 3, 32).is_none());
        }
        for fault in fixture["faults"].as_array().unwrap() {
            let body = json!({"jsonrpc":"2.0","id":1,"error":fault["error"]});
            let isolated = matches!(
                result(body.to_string().as_bytes()),
                Err(Fault::Request | Fault::Reverted)
            );
            assert_eq!(json!(isolated), fault["isolated"]);
        }
        // Only a revert is the contract's own answer.
        for (code, message, expected) in [
            (3, "execution reverted: Invalid token ID", Fault::Reverted),
            (-32000, "execution reverted", Fault::Reverted),
            (-32602, "invalid params", Fault::Request),
            (-32000, "missing trie node", Fault::Unavailable),
        ] {
            let body = json!({"jsonrpc":"2.0","id":1,"error":{"code":code,"message":message}});
            assert_eq!(result(body.to_string().as_bytes()), Err(expected));
        }
        assert_eq!(
            result(br#"{"jsonrpc":"2.0","id":2,"result":"0x"}"#),
            Err(Fault::Unavailable)
        );
    }
}
