use crate::{Result, solana::*};
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Swap {
    pub pool: String,
    pub sender: String,
    pub token_account0: String,
    pub token_account1: String,
    pub amount0: u64,
    pub transfer_fee0: u64,
    pub amount1: u64,
    pub transfer_fee1: u64,
    pub zero_for_one: bool,
    pub sqrt_price_x64: u128,
    pub liquidity: u128,
    pub tick: i32,
    pub trade_fee0: u64,
    pub trade_fee1: u64,
}
pub fn decode_swap(data: &[u8]) -> Result<Swap> {
    if !data.starts_with(&[0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2]) {
        return Err("unknown-event");
    }
    let variant = crate::Variant::Clmm;
    let Ok(crate::SwapEvent::Clmm(event)) = crate::decode(variant, variant.program(), data) else {
        return Err(BAD);
    };
    Ok(Swap {
        pool: event.pool_state.to_string(),
        sender: event.sender.to_string(),
        token_account0: event.token_account0.to_string(),
        token_account1: event.token_account1.to_string(),
        amount0: event.amount0,
        transfer_fee0: event.transfer_fee0,
        amount1: event.amount1,
        transfer_fee1: event.transfer_fee1,
        zero_for_one: event.zero_for_one,
        sqrt_price_x64: event.sqrt_price_x64,
        liquidity: event.liquidity,
        tick: event.tick,
        trade_fee0: event.trade_fee0,
        trade_fee1: event.trade_fee1,
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pool {
    pub amm_config: String,
    pub token_mint0: String,
    pub token_mint1: String,
    pub token_vault0: String,
    pub token_vault1: String,
    pub mint_decimals0: u8,
    pub mint_decimals1: u8,
    pub tick_spacing: u16,
    pub liquidity: u128,
    pub sqrt_price_x64: u128,
    pub tick_current: i32,
    pub protocol_fees_token0: u64,
    pub protocol_fees_token1: u64,
    pub fund_fees_token0: u64,
    pub fund_fees_token1: u64,
    pub status: u8,
    pub fee_on: u8,
    pub open_time: u64,
    pub tick_array_bitmap: [u64; 16],
    pub has_rewards: bool,
    pub has_dynamic_fee: bool,
}
pub fn decode_pool(account: Account<'_>, program: &str) -> Result<Pool> {
    let d = account.check(
        program,
        [0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46],
        1544,
    )?;
    if d.u16(235) == 0 || d.0[390] > 2 {
        return Err(BAD);
    }
    Ok(Pool {
        amm_config: d.key(9),
        token_mint0: d.key(73),
        token_mint1: d.key(105),
        token_vault0: d.key(137),
        token_vault1: d.key(169),
        mint_decimals0: d.0[233],
        mint_decimals1: d.0[234],
        tick_spacing: d.u16(235),
        liquidity: d.u128(237),
        sqrt_price_x64: d.u128(253),
        tick_current: d.i32(269),
        protocol_fees_token0: d.u64(309),
        protocol_fees_token1: d.u64(317),
        fund_fees_token0: d.u64(1064),
        fund_fees_token1: d.u64(1072),
        status: d.0[389],
        fee_on: d.0[390],
        open_time: d.u64(1080),
        tick_array_bitmap: d.bitmap(904),
        has_rewards: (0..3).any(|i| d.bytes::<32>(454 + 169 * i) != [0; 32]),
        has_dynamic_fee: d.0[1096..1176].iter().any(|b| *b != 0),
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub protocol_fee_rate: u32,
    pub trade_fee_rate: u32,
    pub tick_spacing: u16,
    pub fund_fee_rate: u32,
}
pub fn decode_config(account: Account<'_>, program: &str) -> Result<Config> {
    let d = account.check(
        program,
        [0xda, 0xf4, 0x21, 0x68, 0xcb, 0xcb, 0x2b, 0x6f],
        117,
    )?;
    Ok(Config {
        protocol_fee_rate: d.u32(43),
        trade_fee_rate: d.u32(47),
        tick_spacing: d.u16(51),
        fund_fee_rate: d.u32(53),
    })
}
pub const MAX_TICK: i32 = 443636;
pub const MIN_TICK: i32 = -MAX_TICK;
pub const MIN_SQRT_PRICE_X64: u128 = 4295048016;
pub const MAX_SQRT_PRICE_X64: u128 = 79226673521066979257578248091;
pub const TICKS_PER_ARRAY: i32 = 60;
const MULTIPLIERS: [u128; 19] = [
    0xfffcb933bd6fb800,
    0xfff97272373d4000,
    0xfff2e50f5f657000,
    0xffe5caca7e10f000,
    0xffcb9843d60f7000,
    0xff973b41fa98e800,
    0xff2ea16466c9b000,
    0xfe5dee046a9a3800,
    0xfcbe86c7900bb000,
    0xf987a7253ac65800,
    0xf3392b0822bb6000,
    0xe7159475a2caf000,
    0xd097f3bdfd2f2000,
    0xa9f746462d9f8000,
    0x70d869a156f31c00,
    0x31be135f97ed3200,
    0x9aa508b5b85a500,
    0x5d6af8dedc582c,
    0x2216e584f5fa,
];
pub fn sqrt_price_at_tick(t: i32) -> Result<u128> {
    if !(MIN_TICK..=MAX_TICK).contains(&t) {
        return Err("Tick out of range");
    }
    let mut p = 1u128 << 64;
    for (i, m) in MULTIPLIERS.iter().enumerate() {
        if t.unsigned_abs() & (1 << i) != 0 {
            p = (p * m) >> 64
        }
    }
    Ok(if t > 0 { u128::MAX / p } else { p })
}
pub fn tick_at_sqrt_price(p: u128) -> Result<i32> {
    if !(MIN_SQRT_PRICE_X64..MAX_SQRT_PRICE_X64).contains(&p) {
        return Err("Sqrt price out of range");
    }
    let (mut l, mut h) = (MIN_TICK, MAX_TICK);
    while h - l > 1 {
        let mid = l + (h - l) / 2;
        if sqrt_price_at_tick(mid)? <= p {
            l = mid
        } else {
            h = mid
        }
    }
    Ok(l)
}
pub fn tick_array_start(t: i32, spacing: u16) -> Result<i32> {
    let span = i32::from(spacing) * TICKS_PER_ARRAY;
    t.checked_div_euclid(span)
        .and_then(|q| q.checked_mul(span))
        .ok_or(BAD)
}
pub fn tick_array_starts(
    pool: &Pool,
    key: &str,
    extension: Account<'_>,
    program: &str,
) -> Result<Vec<i64>> {
    let d = extension.check(
        program,
        [0x3c, 0x96, 0x24, 0xdb, 0x61, 0x80, 0x8b, 0x99],
        1832,
    )?;
    Ok(indexes(&pool.tick_array_bitmap, Some(d), key, false)?
        .into_iter()
        .map(|i| i64::from(i) * 60 * i64::from(pool.tick_spacing))
        .collect())
}
#[derive(Debug)]
pub struct Tick {
    pub tick: i32,
    pub liquidity_net: i128,
    pub liquidity_gross: u128,
    pub has_limit_orders: bool,
}
#[derive(Debug)]
pub struct TickArray {
    pub pool: String,
    pub start_tick_index: i32,
    pub ticks: Vec<Tick>,
}
pub fn decode_tick_array(account: Account<'_>, program: &str, spacing: u16) -> Result<TickArray> {
    let d = account.check(
        program,
        [0xc0, 0x9b, 0x55, 0xcd, 0x31, 0xf9, 0x81, 0x2a],
        10240,
    )?;
    let start = d.i32(40);
    if tick_array_start(start, spacing)? != start {
        return Err(BAD);
    }
    let mut ticks = Vec::new();
    for i in 0..60 {
        let a = 44 + 168 * i;
        let gross = d.u128(a + 20);
        let orders = d.u64(a + 124) > 0 || d.u64(a + 132) > 0;
        if gross == 0 && !orders {
            continue;
        }
        let tick = start
            .checked_add(i as i32 * i32::from(spacing))
            .ok_or(BAD)?;
        if tick != d.i32(a) {
            return Err(BAD);
        }
        ticks.push(Tick {
            tick,
            liquidity_net: d.u128(a + 4) as i128,
            liquidity_gross: gross,
            has_limit_orders: orders,
        });
    }
    Ok(TickArray {
        pool: d.key(8),
        start_tick_index: start,
        ticks,
    })
}
