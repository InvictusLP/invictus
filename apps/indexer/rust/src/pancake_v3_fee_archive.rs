//! PancakeSwap v3 Swap ABI evidence, not a finalized observation or LP earnings.
use alloy_primitives::{Address, B256};
use alloy_sol_types::{SolEvent, sol};

sol! {
    event Swap(
        address indexed sender, address indexed recipient,
        int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity,
        int24 tick, uint128 protocolFeesToken0, uint128 protocolFeesToken1
    );
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    InvalidSwap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolFeeEvidence {
    pool: Address,
    token0_raw: u128,
    token1_raw: u128,
}

impl ProtocolFeeEvidence {
    pub const fn pool(self) -> Address {
        self.pool
    }

    pub const fn token0_raw(self) -> u128 {
        self.token0_raw
    }

    pub const fn token1_raw(self) -> u128 {
        self.token1_raw
    }
}

/// Decodes exact token-side amounts. The caller, not this ABI, establishes
/// pool deployment and canonicality. No LP or APR amount follows from it.
pub fn decode(
    emitting_pool: Address,
    topics: &[B256],
    data: &[u8],
) -> Result<ProtocolFeeEvidence, Refusal> {
    if emitting_pool.is_zero() {
        return Err(Refusal::InvalidSwap);
    }
    let event = Swap::decode_raw_log_validate(topics, data).map_err(|_| Refusal::InvalidSwap)?;
    let encoded = event.encode_log_data();
    if encoded.topics() != topics || encoded.data.as_ref() != data {
        return Err(Refusal::InvalidSwap);
    }
    Ok(ProtocolFeeEvidence {
        pool: emitting_pool,
        token0_raw: event.protocolFeesToken0,
        token1_raw: event.protocolFeesToken1,
    })
}
