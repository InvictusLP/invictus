//! Pancake Infinity CL archived evidence. The retained representation has no
//! block hash, time, transaction ordinal or receipt commitment, so cannot
//! become persistable product state even when event ABI and pool ID match.
use alloy_primitives::{Address, B256, Bytes, I256, U160, address};
use alloy_sol_types::{SolEvent, sol};
use std::collections::BTreeMap;

pub const BSC: u64 = 56;
pub const MANAGER: Address = address!("a0ffb9c1ce1fe56963b0321b32e7a0302114058b");

sol! {
    event Initialize(
        bytes32 indexed id, address indexed currency0, address indexed currency1,
        address hooks, uint24 fee, bytes32 parameters, uint160 sqrtPriceX96, int24 tick
    );
    event Swap(
        bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1,
        uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee, uint16 protocolFee
    );
}

#[derive(Clone, Debug)]
pub struct SparseLog {
    pub chain: u64,
    pub address: Address,
    pub topics: Vec<B256>,
    pub data: Bytes,
    pub height: u64,
    pub transaction: B256,
    pub log_index: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    WrongLane,
    InvalidLog,
    DuplicatePosition,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PoolJoin {
    MissingEarlierInitialize,
    HooksUnreviewed(Address),
    ArchiveMatchedHooklessInitialize,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ArchiveSwap {
    pub pool: B256,
    pub height: u64,
    pub transaction: B256,
    pub log_index: u32,
    pub sender: Address,
    pub pool_delta0: I256,
    pub pool_delta1: I256,
    pub sqrt_price_x96: U160,
    pub liquidity: u128,
    pub tick: i32,
    pub fee_ppb: u32,
    pub protocol_fee_raw: u16,
    pub pool_join: PoolJoin,
}

#[derive(Debug, PartialEq, Eq)]
pub enum MissingProvenance {
    BlockHash,
    BlockTimestamp,
    TransactionIndex,
    ReceiptCommitment,
}

impl ArchiveSwap {
    /// This sparse archive never provides a canonical witness.
    pub const fn missing_provenance(&self) -> [MissingProvenance; 4] {
        use MissingProvenance::*;
        [
            BlockHash,
            BlockTimestamp,
            TransactionIndex,
            ReceiptCommitment,
        ]
    }
}

pub fn audit(logs: &[SparseLog]) -> Result<Vec<ArchiveSwap>, Refusal> {
    // Compare the retained global log order; feed input order is not trusted.
    let mut sorted = BTreeMap::new();
    for log in logs {
        if log.chain != BSC || log.address != MANAGER {
            return Err(Refusal::WrongLane);
        }
        if log.height == 0 || log.transaction.is_zero() {
            return Err(Refusal::InvalidLog);
        }
        if sorted.insert((log.height, log.log_index), log).is_some() {
            return Err(Refusal::DuplicatePosition);
        }
    }
    let mut init = BTreeMap::new();
    let mut found = Vec::new();
    for log in sorted.values() {
        let topic = log.topics.first().ok_or(Refusal::InvalidLog)?;
        if *topic == Initialize::SIGNATURE_HASH {
            let evt = exact::<Initialize>(log)?;
            if init.insert(evt.id, evt.hooks).is_some() {
                return Err(Refusal::InvalidLog);
            }
        } else if *topic == Swap::SIGNATURE_HASH {
            let evt = exact::<Swap>(log)?;
            let pool_join = match init.get(&evt.id) {
                None => PoolJoin::MissingEarlierInitialize,
                Some(hook) if !hook.is_zero() => PoolJoin::HooksUnreviewed(*hook),
                Some(_) => PoolJoin::ArchiveMatchedHooklessInitialize,
            };
            found.push(ArchiveSwap {
                pool: evt.id,
                height: log.height,
                transaction: log.transaction,
                log_index: log.log_index,
                sender: evt.sender,
                pool_delta0: -I256::try_from(evt.amount0).map_err(|_| Refusal::InvalidLog)?,
                pool_delta1: -I256::try_from(evt.amount1).map_err(|_| Refusal::InvalidLog)?,
                sqrt_price_x96: evt.sqrtPriceX96,
                liquidity: evt.liquidity,
                tick: evt.tick.as_i32(),
                fee_ppb: evt
                    .fee
                    .to::<u32>()
                    .checked_mul(1000)
                    .ok_or(Refusal::InvalidLog)?,
                protocol_fee_raw: evt.protocolFee,
                pool_join,
            });
        } else {
            return Err(Refusal::InvalidLog);
        }
    }
    Ok(found)
}

fn exact<T: SolEvent>(log: &SparseLog) -> Result<T, Refusal> {
    let event =
        T::decode_raw_log_validate(&log.topics, &log.data).map_err(|_| Refusal::InvalidLog)?;
    let encoded = event.encode_log_data();
    if encoded.topics() != log.topics || encoded.data != log.data {
        return Err(Refusal::InvalidLog);
    }
    Ok(event)
}
