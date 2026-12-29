use crate::{BaseInterval, BlockInput, BlockLog, interval::verify_interval};
use alloy_consensus::Header;
use alloy_eips::Encodable2718;
use alloy_primitives::keccak256;
use alloy_primitives::{Address, B256, Bytes, Log};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Packet {
    version: u8,
    from: u64,
    to: u64,
    parent_hash: B256,
    address: Address,
    topic0: B256,
    blocks: Vec<ReadBlock>,
    candidates: Vec<Candidate>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawBlock {
    anchor: Anchor,
    block: Value,
    receipts: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(try_from = "RawBlock")]
struct ReadBlock {
    anchor: Anchor,
    block: Body,
    receipts: Vec<OpReceiptEnvelope>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Anchor {
    pub number: u64,
    pub hash: B256,
    pub parent_hash: B256,
}

#[derive(Deserialize)]
struct Body {
    #[serde(flatten)]
    header: Header,
    transactions: Vec<OpTxEnvelope>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Candidate {
    block_number: String,
    block_hash: B256,
    transaction_hash: B256,
    transaction_index: String,
    log_index: String,
    address: Address,
    topics: Vec<B256>,
    data: Bytes,
    #[serde(default)]
    removed: bool,
}

pub fn quantity(value: &str) -> Result<u64, String> {
    let digits = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
        .ok_or("invalid log quantity")?;
    if digits.starts_with('0') && digits.len() != 1 {
        return Err("invalid log quantity".into());
    }
    if !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        return Err("invalid log quantity".into());
    }
    u64::from_str_radix(digits, 16)
        .ok()
        .filter(|n| *n < (1 << 53))
        .ok_or_else(|| "invalid log quantity".into())
}

pub fn verify(packet: &Packet) -> Result<serde_json::Value, String> {
    verify_for_chain(packet, crate::BASE_CHAIN_ID)
}

fn verify_for_chain(packet: &Packet, chain: u64) -> Result<Value, String> {
    if packet.version != 1 {
        return Err("unsupported proof packet version".into());
    }
    const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
    if packet.from > MAX_SAFE_INTEGER || packet.to > MAX_SAFE_INTEGER {
        return Err("proof height out of range".into());
    }
    let blocks = packet
        .blocks
        .iter()
        .map(|read| {
            let header = &read.block.header;
            if read.anchor.number != header.number || read.anchor.parent_hash != header.parent_hash
            {
                return Err("block differs from witness metadata");
            }
            Ok(BlockInput {
                anchored_hash: read.anchor.hash,
                header,
                transactions: &read.block.transactions,
                receipts: &read.receipts,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let payloads = packet
        .candidates
        .iter()
        .map(|candidate| {
            if candidate.removed {
                return Err("removed candidate log");
            }
            Log::new(
                candidate.address,
                candidate.topics.clone(),
                candidate.data.clone(),
            )
            .ok_or("invalid candidate topics")
        })
        .collect::<Result<Vec<_>, _>>()?;
    let candidates = packet
        .candidates
        .iter()
        .zip(&payloads)
        .map(|(candidate, log)| {
            Ok::<_, String>(BlockLog {
                block_number: quantity(&candidate.block_number)?,
                block_hash: candidate.block_hash,
                transaction_hash: candidate.transaction_hash,
                transaction_index: usize::try_from(quantity(&candidate.transaction_index)?)
                    .map_err(|_| "transaction index out of range")?,
                log_index: usize::try_from(quantity(&candidate.log_index)?)
                    .map_err(|_| "log index out of range")?,
                log,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let interval = verify_interval(
        chain,
        BaseInterval {
            from: packet.from,
            to: packet.to,
            parent_hash: packet.parent_hash,
            address: packet.address,
            topic0: packet.topic0,
        },
        &blocks,
        &candidates,
    )
    .map_err(|error| format!("interval rejected: {error:?}"))?;
    let (block, hash) = interval.tip();
    Ok(
        serde_json::json!({ "version": 1, "block": block, "hash": hash, "matched": interval.logs().len() }),
    )
}

pub(crate) fn number(value: &Value) -> Result<u64, String> {
    quantity(value.as_str().ok_or("expected quantity")?)
}

fn hash(value: &Value) -> Result<B256, String> {
    value
        .as_str()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "expected hash".into())
}

// Consensus roots do not cover the provider's position and identity fields.
impl TryFrom<RawBlock> for ReadBlock {
    type Error = String;
    fn try_from(raw: RawBlock) -> Result<Self, String> {
        let RawBlock {
            anchor,
            block,
            receipts,
        } = raw;
        let txs = block["transactions"]
            .as_array()
            .ok_or("missing transactions")?;
        if hash(&block["hash"])? != anchor.hash || txs.len() != receipts.len() {
            return Err("inconsistent body".into());
        }
        let mut next = 0;
        for (i, (tx, r)) in txs.iter().zip(&receipts).enumerate() {
            let pos = |row: &Value| -> Result<bool, String> {
                Ok(hash(&row["blockHash"])? == anchor.hash
                    && number(&row["blockNumber"])? == anchor.number
                    && number(&row["transactionIndex"])? == i as u64)
            };
            if !pos(tx)?
                || !pos(r)?
                || hash(&tx["hash"])? != hash(&r["transactionHash"])?
                || number(&tx["type"])? != number(&r["type"])?
            {
                return Err("conflicting transaction metadata".into());
            }
            for log in r["logs"].as_array().ok_or("missing logs")? {
                if !pos(log)?
                    || hash(&log["transactionHash"])? != hash(&tx["hash"])?
                    || number(&log["logIndex"])? != next
                    || log.get("removed").is_some_and(|v| v != false)
                {
                    return Err("conflicting receipt log metadata".into());
                }
                next += 1;
            }
        }
        let block: Body = serde_json::from_value(block).map_err(|_| "invalid body")?;
        for (tx, r) in block.transactions.iter().zip(&receipts) {
            if keccak256(tx.encoded_2718()) != hash(&r["transactionHash"])? {
                return Err("uncommitted transaction identity".into());
            }
        }
        Ok(Self {
            anchor,
            block,
            receipts: serde_json::from_value(Value::Array(receipts))
                .map_err(|_| "invalid receipts")?,
        })
    }
}

impl Packet {
    pub(crate) fn stage(self, chain: u64) -> Result<Value, String> {
        use alloy_eips::Typed2718;
        if chain != crate::BASE_CHAIN_ID
            && self
                .blocks
                .iter()
                .flat_map(|b| &b.receipts)
                .any(|r| r.ty() == 126)
        {
            return Err("deposit outside Base".into());
        }
        verify_for_chain(&self, chain)?;
        serde_json::to_value(self.candidates).map_err(|_| "cannot encode logs".into())
    }
}
