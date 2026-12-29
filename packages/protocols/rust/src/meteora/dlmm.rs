use crate::{Result, solana::*};
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Swap {
    pub pool: String,
    pub trader: String,
    pub start_bin_id: i32,
    pub end_bin_id: i32,
    pub swap_for_y: bool,
    pub fee_rate: u128,
    pub amount_in: u64,
    pub amount_left: u64,
    pub amount_out: u64,
    pub mm_fee: u64,
    pub protocol_fee: u64,
    pub limit_order_fee: u64,
    pub host_fee: u64,
    pub fees_on_input: bool,
    pub fees_on_token_x: bool,
}
pub fn decode_swap(data: &[u8]) -> Result<Swap> {
    if !data.starts_with(&[46, 116, 82, 215, 148, 27, 84, 77]) {
        return Err("unknown-event");
    }
    let variant = crate::Variant::Dlmm;
    let Ok(crate::SwapEvent::Dlmm(event)) = crate::decode(variant, variant.program(), data) else {
        return Err(BAD);
    };
    Ok(Swap {
        pool: event.lb_pair.to_string(),
        trader: event.from.to_string(),
        start_bin_id: event.start_bin_id,
        end_bin_id: event.end_bin_id,
        swap_for_y: event.swap_for_y,
        fee_rate: event.fee_bps,
        amount_in: event.amount_in,
        amount_left: event.amount_left,
        amount_out: event.amount_out,
        mm_fee: event.mm_fee,
        protocol_fee: event.protocol_fee,
        limit_order_fee: event.limit_order_fee,
        host_fee: event.host_fee,
        fees_on_input: event.fees_on_input,
        fees_on_token_x: event.fees_on_token_x,
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pool {
    pub base_factor: u16,
    pub filter_period: u16,
    pub decay_period: u16,
    pub reduction_factor: u16,
    pub variable_fee_control: u32,
    pub max_volatility_accumulator: u32,
    pub min_bin_id: i32,
    pub max_bin_id: i32,
    pub protocol_share: u16,
    pub base_fee_power_factor: u8,
    pub function_type: u8,
    pub collect_fee_mode: u8,
    pub volatility_accumulator: u32,
    pub active_id: i32,
    pub bin_step: u16,
    pub status: u8,
    pub token_x_mint: String,
    pub token_y_mint: String,
    pub reserve_x: String,
    pub reserve_y: String,
    pub protocol_fee_x: u64,
    pub protocol_fee_y: u64,
    pub oracle: String,
    pub pair_type: u8,
    pub activation_type: u8,
    pub activation_point: u64,
    pub has_rewards: bool,
    pub token_x_program_flag: u8,
    pub token_y_program_flag: u8,
    pub bin_array_bitmap: [u64; 16],
    pub volatility_reference: u32,
    pub index_reference: i32,
    pub last_update_timestamp: i64,
}
pub fn decode_pool(account: Account<'_>, program: &str) -> Result<Pool> {
    let d = account.check(program, [33, 11, 49, 98, 181, 101, 177, 13], 904)?;
    Ok(Pool {
        base_factor: d.u16(8),
        filter_period: d.u16(10),
        decay_period: d.u16(12),
        reduction_factor: d.u16(14),
        variable_fee_control: d.u32(16),
        max_volatility_accumulator: d.u32(20),
        min_bin_id: d.i32(24),
        max_bin_id: d.i32(28),
        protocol_share: d.u16(32),
        base_fee_power_factor: d.0[34],
        function_type: d.0[35],
        collect_fee_mode: d.0[36],
        volatility_accumulator: d.u32(40),
        active_id: d.i32(76),
        bin_step: d.u16(80),
        status: d.0[82],
        token_x_mint: d.key(88),
        token_y_mint: d.key(120),
        reserve_x: d.key(152),
        reserve_y: d.key(184),
        protocol_fee_x: d.u64(216),
        protocol_fee_y: d.u64(224),
        oracle: d.key(552),
        pair_type: d.0[75],
        activation_type: d.0[86],
        activation_point: d.u64(816),
        has_rewards: (0..2).any(|i| d.bytes::<32>(264 + 144 * i) != [0; 32]),
        token_x_program_flag: d.0[880],
        token_y_program_flag: d.0[881],
        bin_array_bitmap: d.bitmap(584),
        volatility_reference: d.u32(44),
        index_reference: d.i32(48),
        last_update_timestamp: d.i64(56),
    })
}
use crate::{Int, Ratio, bin, pow2};
pub const HARD_MAX_BINS: u32 = 1400;
pub const BINS_PER_ARRAY: i32 = 70;
pub fn check_bin_range(lower: i32, upper: i32) -> Result<u32> {
    if lower > upper {
        return Err("not-a-range");
    }
    let distance = lower.abs_diff(upper);
    if distance >= HARD_MAX_BINS {
        return Err("too-many-bins");
    }
    Ok(distance + 1)
}
pub fn crossed_bin_array_indexes(a: i32, b: i32) -> std::ops::RangeInclusive<i32> {
    a.min(b).div_euclid(70)..=a.max(b).div_euclid(70)
}
pub fn bin_price(id: i32, step: u16) -> Result<Option<u128>> {
    if step == 0 {
        return Err("Invalid bin");
    }
    Ok(bin::price(id, step, 64)
        .ok()
        .and_then(|p| p.try_into().ok()))
}
pub fn bin_price_to_price(price: u128, a: u8, b: u8) -> Result<Ratio> {
    Ratio::scaled(Int::from(price), pow2(64), a, b)
}
#[derive(Debug, Clone)]
pub struct Bin {
    pub amount_x: u64,
    pub amount_y: u64,
    pub price: u128,
    pub liquidity_supply: u128,
    pub open_order_amount: u64,
    pub processed_order_remaining: u64,
    pub limit_order_ask_side: bool,
}
#[derive(Debug)]
pub struct BinArray {
    pub index: i64,
    pub lb_pair: String,
    pub bins: [Bin; 70],
}
pub fn decode_bin_array(account: Account<'_>, program: &str) -> Result<BinArray> {
    let d = account.check(program, [92, 142, 92, 220, 5, 148, 70, 181], 10136)?;
    Ok(BinArray {
        index: d.i64(8),
        lb_pair: d.key(24),
        bins: std::array::from_fn(|i| {
            let a = 56 + 144 * i;
            Bin {
                amount_x: d.u64(a),
                amount_y: d.u64(a + 8),
                price: d.u128(a + 16),
                liquidity_supply: d.u128(a + 32),
                open_order_amount: d.u64(a + 112),
                processed_order_remaining: d.u64(a + 128),
                limit_order_ask_side: d.0[a + 140] != 0,
            }
        }),
    })
}
pub fn bin_array_indexes(
    pool: &Pool,
    key: &str,
    extension: Option<Account<'_>>,
    program: &str,
) -> Result<Vec<i32>> {
    let d = extension
        .map(|a| a.check(program, [80, 111, 124, 113, 55, 237, 18, 5], 1576))
        .transpose()?;
    indexes(&pool.bin_array_bitmap, d, key, true)
}
