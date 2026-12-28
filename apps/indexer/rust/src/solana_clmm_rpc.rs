//! Checks the Solana full-block RPC response *shape* and retains CLMM log order.
//! A provider claim is not finality, canonical range coverage, or write authority.

use std::collections::HashSet;

use invictus_carbon_events::clmm_source::{ObservedDelta, SourceRefusal, observed_deltas};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};

#[derive(Clone, Copy)]
pub struct BlockRequest {
    pub id: u64,
    pub slot: u64,
}

impl BlockRequest {
    pub fn body(self) -> Value {
        json!({
            "jsonrpc": "2.0", "id": self.id, "method": "getBlock",
            "params": [self.slot, {
                "commitment": "finalized", "encoding": "json",
                "transactionDetails": "full", "maxSupportedTransactionVersion": 0,
                "rewards": false
            }]
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct ReportedBlock {
    pub slot: u64,
    pub parent_slot: u64,
    pub block_hash: [u8; 32],
    pub previous_block_hash: [u8; 32],
    pub unix_seconds: i64,
    pub transaction_count: usize,
    pub swaps: Vec<ObservedDelta>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum BlockRefusal {
    InvalidEnvelope,
    RpcError(i64),
    BlockUnavailable,
    InvalidBlock,
    UnsupportedVersion(usize),
    InvalidSignature(usize),
    DuplicateSignature(usize),
    MissingMetadata(usize),
    InvalidStatus(usize),
    MissingLogs(usize),
    InvalidTrace(usize, SourceRefusal),
}

#[derive(Default)]
enum Field<T> {
    #[default]
    Missing,
    Present(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Field<T> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        T::deserialize(d).map(Self::Present)
    }
}

#[derive(Deserialize)]
struct Envelope {
    jsonrpc: String,
    id: u64,
    #[serde(default)]
    result: Field<Box<RawValue>>,
    #[serde(default)]
    error: Field<RpcError>,
}

#[derive(Deserialize)]
struct RpcError {
    code: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireBlock {
    blockhash: String,
    previous_blockhash: String,
    parent_slot: u64,
    block_time: i64,
    transactions: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    transaction: Transaction,
    #[serde(default)]
    version: Value,
    meta: Option<Meta>,
}

#[derive(Deserialize)]
struct Transaction {
    signatures: Vec<String>,
    message: Message,
}

#[derive(Deserialize)]
struct Message {
    instructions: Vec<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meta {
    #[serde(default)]
    err: Field<Value>,
    log_messages: Option<Vec<String>>,
}

fn decode_base58<const N: usize>(value: &str) -> Option<[u8; N]> {
    let mut bytes = [0; N];
    (value.len() >= N
        && value.len() <= N * 11 / 8
        && bs58::decode(value).onto(&mut bytes).ok() == Some(N)
        && bytes != [0; N])
        .then_some(bytes)
}

pub fn inspect_response(request: BlockRequest, body: &[u8]) -> Result<ReportedBlock, BlockRefusal> {
    use BlockRefusal::*;
    let response: Envelope = serde_json::from_slice(body).map_err(|_| InvalidEnvelope)?;
    if response.jsonrpc != "2.0" || response.id != request.id {
        return Err(InvalidEnvelope);
    }
    let result = match (response.result, response.error) {
        (Field::Missing, Field::Present(error)) => return Err(RpcError(error.code)),
        (Field::Present(result), Field::Missing) if result.get() == "null" => {
            return Err(BlockUnavailable);
        }
        (Field::Present(result), Field::Missing) => result,
        _ => return Err(InvalidEnvelope),
    };
    let block: WireBlock = serde_json::from_str(result.get()).map_err(|_| InvalidBlock)?;
    let block_hash = decode_base58(&block.blockhash).ok_or(InvalidBlock)?;
    let previous_block_hash = decode_base58(&block.previous_blockhash).ok_or(InvalidBlock)?;
    if block.parent_slot >= request.slot
        || block.block_time <= 0
        || block_hash == previous_block_hash
    {
        return Err(InvalidBlock);
    }

    let mut signatures = HashSet::with_capacity(block.transactions.len());
    let mut swaps = Vec::new();
    let transaction_count = block.transactions.len();
    for (index, entry) in block.transactions.into_iter().enumerate() {
        if entry.version.as_str() != Some("legacy") && entry.version.as_u64() != Some(0) {
            return Err(UnsupportedVersion(index));
        }
        let signature = entry
            .transaction
            .signatures
            .first()
            .ok_or(InvalidSignature(index))?;
        let key = decode_base58::<64>(signature).ok_or(InvalidSignature(index))?;
        if !signatures.insert(key) {
            return Err(DuplicateSignature(index));
        }
        let meta = entry.meta.ok_or(MissingMetadata(index))?;
        match meta.err {
            Field::Present(Value::Null) => {}
            // TransactionError wire forms are unit variants (strings) or
            // externally tagged variants (objects). Failed writes roll back.
            Field::Present(Value::String(error)) if !error.is_empty() => continue,
            Field::Present(Value::Object(error)) if error.len() == 1 => continue,
            _ => return Err(InvalidStatus(index)),
        }
        let logs = meta.log_messages.ok_or(MissingLogs(index))?;
        if entry.transaction.message.instructions.is_empty() {
            return Err(InvalidBlock);
        }
        let tx_index = u32::try_from(index).map_err(|_| InvalidBlock)?;
        swaps.extend(
            observed_deltas(signature, tx_index, &logs, false)
                .map_err(|error| InvalidTrace(index, error))?,
        );
    }
    Ok(ReportedBlock {
        slot: request.slot,
        parent_slot: block.parent_slot,
        block_hash,
        previous_block_hash,
        unix_seconds: block.block_time,
        transaction_count,
        swaps,
    })
}
