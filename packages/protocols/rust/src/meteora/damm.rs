use crate::{Int, Result, div, solana::*};
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Swap {
    pub pool: String,
    pub a_to_b: bool,
    pub collect_fee_mode: u8,
    pub has_referral: bool,
    pub amount0: u64,
    pub amount1: u64,
    pub swap_mode: u8,
    pub included_fee_input_amount: u64,
    pub excluded_fee_input_amount: u64,
    pub amount_left: u64,
    pub output_amount: u64,
    pub next_sqrt_price: u128,
    pub claiming_fee: u64,
    pub protocol_fee: u64,
    pub compounding_fee: u64,
    pub referral_fee: u64,
    pub included_transfer_fee_amount_in: u64,
    pub included_transfer_fee_amount_out: u64,
    pub excluded_transfer_fee_amount_out: u64,
    pub current_timestamp: u64,
    pub reserve_a_amount: u64,
    pub reserve_b_amount: u64,
}
pub fn decode_swap(data: &[u8]) -> Result<Swap> {
    if !data.starts_with(&[189, 66, 51, 168, 38, 80, 117, 153]) {
        return Err("unknown-event");
    }
    let variant = crate::Variant::Damm;
    let Ok(crate::SwapEvent::Damm(event)) = crate::decode(variant, variant.program(), data) else {
        return Err(BAD);
    };
    Ok(Swap {
        pool: event.pool.to_string(),
        a_to_b: event.trade_direction == 0,
        collect_fee_mode: event.collect_fee_mode,
        has_referral: event.has_referral,
        amount0: event.params.amount0,
        amount1: event.params.amount1,
        swap_mode: event.params.swap_mode,
        included_fee_input_amount: event.swap_result.included_fee_input_amount,
        excluded_fee_input_amount: event.swap_result.excluded_fee_input_amount,
        amount_left: event.swap_result.amount_left,
        output_amount: event.swap_result.output_amount,
        next_sqrt_price: event.swap_result.next_sqrt_price,
        claiming_fee: event.swap_result.claiming_fee,
        protocol_fee: event.swap_result.protocol_fee,
        compounding_fee: event.swap_result.compounding_fee,
        referral_fee: event.swap_result.referral_fee,
        included_transfer_fee_amount_in: event.included_transfer_fee_amount_in,
        included_transfer_fee_amount_out: event.included_transfer_fee_amount_out,
        excluded_transfer_fee_amount_out: event.excluded_transfer_fee_amount_out,
        current_timestamp: event.current_timestamp,
        reserve_a_amount: event.reserve_a_amount,
        reserve_b_amount: event.reserve_b_amount,
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pool {
    pub token_a_mint: String,
    pub token_b_mint: String,
    pub token_a_vault: String,
    pub token_b_vault: String,
    pub liquidity: u128,
    pub permanent_lock_liquidity: u128,
    pub sqrt_min_price: u128,
    pub sqrt_max_price: u128,
    pub sqrt_price: u128,
    pub activation_point: u64,
    pub activation_type: u8,
    pub pool_status: u8,
    pub token_a_flag: u8,
    pub token_b_flag: u8,
    pub collect_fee_mode: u8,
    pub pool_type: u8,
    pub fee_version: u8,
    pub token_a_amount: u64,
    pub token_b_amount: u64,
    pub layout_version: u8,
    pub protocol_a_fee: u64,
    pub protocol_b_fee: u64,
    pub cliff_fee_numerator: u64,
    pub base_fee_mode: u8,
    pub number_of_period: u16,
    pub period_frequency: u64,
    pub reduction_factor: u64,
    pub protocol_fee_percent: u8,
    pub referral_fee_percent: u8,
    pub compounding_fee_bps: u16,
    pub dynamic_fee: bool,
}
pub fn decode_pool(account: Account<'_>, program: &str) -> Result<Pool> {
    let d = account.check(
        program,
        [0xf1, 0x9a, 0x6d, 0x04, 0x11, 0xb1, 0x6d, 0xbc],
        1112,
    )?;
    Ok(Pool {
        token_a_mint: d.key(168),
        token_b_mint: d.key(200),
        token_a_vault: d.key(232),
        token_b_vault: d.key(264),
        liquidity: d.u128(360),
        permanent_lock_liquidity: d.u128(552),
        sqrt_min_price: d.u128(424),
        sqrt_max_price: d.u128(440),
        sqrt_price: d.u128(456),
        activation_point: d.u64(472),
        activation_type: d.0[480],
        pool_status: d.0[481],
        token_a_flag: d.0[482],
        token_b_flag: d.0[483],
        collect_fee_mode: d.0[484],
        pool_type: d.0[485],
        fee_version: d.0[486],
        token_a_amount: d.u64(680),
        token_b_amount: d.u64(688),
        layout_version: d.0[696],
        protocol_a_fee: d.u64(392),
        protocol_b_fee: d.u64(400),
        cliff_fee_numerator: d.u64(8),
        base_fee_mode: d.0[16],
        number_of_period: d.u16(22),
        period_frequency: d.u64(24),
        reduction_factor: d.u64(32),
        protocol_fee_percent: d.0[48],
        referral_fee_percent: d.0[50],
        compounding_fee_bps: d.u16(54),
        dynamic_fee: d.0[56] != 0,
    })
}

const FEE_DENOMINATOR: u32 = 1_000_000_000;

/// What a swap reads of a pool: one price range, square-root prices in Q64.64.
#[derive(Debug, Clone)]
pub struct Curve {
    pub liquidity: Int,
    pub sqrt_price: Int,
    pub sqrt_min_price: Int,
    pub sqrt_max_price: Int,
    pub activation_point: u64,
    pub pool_status: u8,
    /// The token program flags of token A and token B; zero is the classic program.
    pub token_flags: [u8; 2],
    pub collect_fee_mode: u8,
    pub fee_version: u8,
    pub fee_numerator: u64,
    pub number_of_period: u64,
    pub dynamic_fee: bool,
}

/// What a swap does, in base units, and the square-root price after it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quote {
    pub amount_out: Int,
    pub fee: Int,
    /// The fee is taken from the input; else from the output.
    pub fee_on_input: bool,
    pub sqrt_price: Int,
}

/// `get_swap_result_from_exact_input` of a concentrated-liquidity pool. `current_point` is the slot or the timestamp,
/// whichever the pool's activation counts in. A pool whose fee changes with time or volatility, that compounds, or whose
/// mints are not the classic token program's is `unsupported`, never an estimate.
pub fn quote_exact_in(
    curve: &Curve,
    amount_in: &Int,
    a_to_b: bool,
    current_point: u64,
) -> Result<Quote> {
    if curve.pool_status != 0 || current_point < curve.activation_point {
        return Err("inactive");
    }
    let max_fee = match curve.fee_version {
        0 => 500_000_000,
        1 => 990_000_000,
        _ => return Err("unsupported"),
    };
    if curve.collect_fee_mode > 1
        || curve.token_flags != [0; 2]
        || curve.dynamic_fee
        || curve.number_of_period != 0
    {
        return Err("unsupported");
    }
    if amount_in <= &Int::ZERO {
        return Err("zero-amount");
    }
    if amount_in.bits() > 64 {
        return Err("overflow");
    }
    let (root, liquidity) = (&curve.sqrt_price, &curve.liquidity);
    if liquidity <= &Int::ZERO {
        return Err("insufficient-liquidity");
    }
    let rate = curve.fee_numerator.min(max_fee);
    let take = |amount: &Int| div(amount * rate, FEE_DENOMINATOR.into(), true);
    let fee_on_input = curve.collect_fee_mode == 1 && !a_to_b;
    let input_fee = if fee_on_input {
        take(amount_in)
    } else {
        Int::ZERO
    };
    let kept = amount_in - &input_fee;
    let (next, gross) = if a_to_b {
        let next = div(liquidity * root, liquidity + kept * root, true);
        if next < curve.sqrt_min_price {
            return Err("out-of-range");
        }
        let gross = (liquidity * (root - &next)) >> 128_usize;
        (next, gross)
    } else {
        let next = root + (kept << 128_usize) / liquidity;
        if next.bits() > 128 {
            return Err("overflow");
        }
        if next > curve.sqrt_max_price {
            return Err("out-of-range");
        }
        if root <= &Int::ZERO {
            return Err("overflow");
        }
        let gross = liquidity * (&next - root) / (root * &next);
        (next, gross)
    };
    if gross.bits() > 64 {
        return Err("overflow");
    }
    let output_fee = if fee_on_input {
        Int::ZERO
    } else {
        take(&gross)
    };
    Ok(Quote {
        amount_out: gross - &output_fee,
        fee: input_fee + output_fee,
        fee_on_input,
        sqrt_price: next,
    })
}
