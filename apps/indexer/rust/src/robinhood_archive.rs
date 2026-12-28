use alloy_primitives::{Address, B256, Bytes, I256, U160, address, b256};
use alloy_sol_types::{SolEvent, sol};

pub const CHAIN: u64 = 4663;
pub const MANAGER: Address = address!("8366a39cc670b4001a1121b8f6a443a643e40951");
pub const POOL: B256 = b256!("3c93b57aaeb4b8bbfa040e5d47b65bd63c8362baa984d8dc872f9d819c8a1bd0");

sol! {
    event Swap(
        bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1,
        uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee
    );
}

#[derive(Debug, Clone)]
pub struct ArchiveLog {
    pub chain: u64,
    pub emitter: Address,
    pub topics: Vec<B256>,
    pub data: Bytes,
    pub height: u64,
    pub archive_block: B256,
    pub observed_at: u64,
    pub transaction: B256,
    pub transaction_index: u32,
    pub event_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct ArchiveObservation {
    pub chain: u64,
    pub manager: Address,
    pub pool: B256,
    pub sender: Address,
    pub height: u64,
    pub archive_block: B256,
    pub observed_at: u64,
    pub transaction: B256,
    pub transaction_index: u32,
    pub event_ordinal: u32,
    pub event_revision: u64,
    pub pool_delta0: I256,
    pub pool_delta1: I256,
    pub sqrt_price_x96: U160,
    pub liquidity: u128,
    pub tick: i32,
    pub fee_ppb: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    WrongLane,
    InvalidAbi,
    InvalidMetadata,
    OutOfOrder,
}

pub fn observations(logs: &[ArchiveLog]) -> Result<Vec<ArchiveObservation>, Refusal> {
    let mut rows = Vec::with_capacity(logs.len());
    let mut prev: Option<&ArchiveLog> = None;
    for l in logs {
        if l.chain != CHAIN || l.emitter != MANAGER || l.topics.get(1) != Some(&POOL) {
            return Err(Refusal::WrongLane);
        }
        if l.height == 0
            || l.archive_block.is_zero()
            || l.transaction.is_zero()
            || l.observed_at == 0
        {
            return Err(Refusal::InvalidMetadata);
        }
        let position = (l.height, l.event_index);
        if prev.is_some_and(|old| {
            (old.height, old.event_index) >= position
                || (l.height == old.height
                    && (l.transaction_index < old.transaction_index
                        || (l.transaction_index == old.transaction_index
                            && l.transaction != old.transaction)
                        || l.archive_block != old.archive_block
                        || l.observed_at != old.observed_at))
                || (l.height > old.height && l.observed_at < old.observed_at)
        }) {
            return Err(Refusal::OutOfOrder);
        }
        prev = Some(l);
        let event =
            Swap::decode_raw_log_validate(&l.topics, &l.data).map_err(|_| Refusal::InvalidAbi)?;
        let encoded = event.encode_log_data();
        if encoded.topics() != l.topics || encoded.data != l.data {
            return Err(Refusal::InvalidAbi);
        }
        let event_ordinal = l
            .event_index
            .checked_add(1)
            .ok_or(Refusal::InvalidMetadata)?;
        let event_revision = l
            .height
            .checked_mul(1u64 << 32)
            .and_then(|v| v.checked_add(u64::from(l.event_index)))
            .ok_or(Refusal::InvalidMetadata)?;
        rows.push(ArchiveObservation {
            chain: l.chain,
            manager: l.emitter,
            pool: event.id,
            sender: event.sender,
            height: l.height,
            archive_block: l.archive_block,
            observed_at: l.observed_at,
            transaction: l.transaction,
            transaction_index: l.transaction_index,
            event_ordinal,
            event_revision,
            // ABI values describe the swapper. Widen before changing perspective.
            pool_delta0: -I256::try_from(event.amount0).map_err(|_| Refusal::InvalidAbi)?,
            pool_delta1: -I256::try_from(event.amount1).map_err(|_| Refusal::InvalidAbi)?,
            sqrt_price_x96: event.sqrtPriceX96,
            liquidity: event.liquidity,
            tick: event.tick.as_i32(),
            fee_ppb: event
                .fee
                .to::<u32>()
                .checked_mul(1000)
                .ok_or(Refusal::InvalidAbi)?,
        });
    }
    Ok(rows)
}
