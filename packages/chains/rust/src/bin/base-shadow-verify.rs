use std::io::{self, Read};

use alloy_consensus::Header;
use alloy_primitives::{Address, B256, Bytes, Log};
use invictus_chain_proof::{BaseInterval, BlockInput, BlockLog, verify_base_interval};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Packet {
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
struct ReadBlock {
    anchor: Anchor,
    block: Body,
    receipts: Vec<OpReceiptEnvelope>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Anchor {
    number: u64,
    hash: B256,
    parent_hash: B256,
}

#[derive(Deserialize)]
struct Body {
    #[serde(flatten)]
    header: Header,
    transactions: Vec<OpTxEnvelope>,
}

#[derive(Deserialize)]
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

fn quantity(value: &str) -> Result<u64, String> {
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
    u64::from_str_radix(digits, 16).map_err(|_| "invalid log quantity".into())
}

fn verify(packet: Packet) -> Result<serde_json::Value, String> {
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
    let interval = verify_base_interval(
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

fn read_packet() -> Result<Packet, String> {
    let mut args = std::env::args().skip(1);
    let limit = args
        .next()
        .and_then(|arg| arg.parse::<u64>().ok())
        .filter(|limit| *limit > 0)
        .and_then(|limit| limit.checked_add(1))
        .ok_or("expected a positive packet byte limit")?;
    if args.next().is_some() {
        return Err("expected only the packet byte limit".into());
    }
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(limit)
        .read_to_end(&mut bytes)
        .map_err(|_| "cannot read proof packet")?;
    if u64::try_from(bytes.len()).map_or(true, |size| size >= limit) {
        return Err("proof packet exceeds the byte limit".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "invalid proof packet".into())
}

fn main() -> std::process::ExitCode {
    match read_packet().and_then(verify) {
        Ok(ack) => {
            println!("{ack}");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}
