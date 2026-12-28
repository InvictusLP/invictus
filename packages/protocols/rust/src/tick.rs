//! Q96 tick pools. The inverse searches the monotone forward map (at most 21 probes).
use crate::{Int, Ratio, Result, div, pow2};
pub const MAX_TICK: i32 = 887272;
pub const MIN_TICK: i32 = -MAX_TICK;
const MILLION: u32 = 1_000_000;
const FACTORS: [u128; 20] = [
    0xfffcb933bd6fad37aa2d162d1a594001,
    0xfff97272373d413259a46990580e213a,
    0xfff2e50f5f656932ef12357cf3c7fdcc,
    0xffe5caca7e10e4e61c3624eaa0941cd0,
    0xffcb9843d60f6159c9db58835c926644,
    0xff973b41fa98c081472e6896dfb254c0,
    0xff2ea16466c96a3843ec78b326b52861,
    0xfe5dee046a99a2a811c461f1969c3053,
    0xfcbe86c7900a88aedcffc83b479aa3a4,
    0xf987a7253ac413176f2b074cf7815e54,
    0xf3392b0822b70005940c7a398e4b70f3,
    0xe7159475a2c29b7443b29c7fa6e889d9,
    0xd097f3bdfd2022b8845ad8f792aa5825,
    0xa9f746462d870fdf8a65dc1f90e061e5,
    0x70d869a156d2a1b890bb3df62baf32f7,
    0x31be135f97d08fd981231505542fcfa6,
    0x9aa508b5b7a84e1c677de54f3e99bc9,
    0x5d6af8dedb81196699c329225ee604,
    0x2216e584f5fa1ea926041bedfe98,
    0x48a170391f7dc42444e8fa2,
];
pub fn tick_to_sqrt_price(tick: i32) -> Result<Int> {
    if !(MIN_TICK..=MAX_TICK).contains(&tick) {
        return Err("Tick out of range");
    }
    let mut ratio = pow2(128);
    for (i, factor) in FACTORS.iter().enumerate() {
        if tick.unsigned_abs() & (1 << i) != 0 {
            ratio = (ratio * factor) >> 128
        }
    }
    if tick > 0 {
        ratio = (pow2(256) - 1) / ratio
    }
    Ok(div(ratio, pow2(32), true))
}
pub fn sqrt_price_to_tick(price: &Int) -> Result<i32> {
    let (mut lo, mut hi) = (MIN_TICK, MAX_TICK);
    if price < &tick_to_sqrt_price(lo)? || price >= &tick_to_sqrt_price(hi)? {
        return Err("Sqrt price out of range");
    }
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if tick_to_sqrt_price(mid)? <= *price {
            lo = mid
        } else {
            hi = mid
        }
    }
    Ok(lo)
}
pub fn sqrt_price_to_price(p: Int, a: u8, b: u8) -> Result<Ratio> {
    if p <= Int::ZERO {
        return Err("Sqrt price must be positive");
    }
    Ratio::scaled(&p * &p, pow2(192), a, b)
}
pub fn tick_to_price(t: i32, a: u8, b: u8) -> Result<Ratio> {
    sqrt_price_to_price(tick_to_sqrt_price(t)?, a, b)
}
pub fn price_to_sqrt_price(p: &Ratio, a: u8, b: u8) -> Result<Int> {
    let raw = Ratio::scaled(&p.numerator << 192, p.denominator.clone(), b, a)?;
    let s = (raw.numerator / raw.denominator).sqrt();
    if s < tick_to_sqrt_price(MIN_TICK)? || s > tick_to_sqrt_price(MAX_TICK)? {
        return Err("Price out of range");
    }
    Ok(s)
}
pub fn price_to_tick(p: &Ratio, a: u8, b: u8) -> Result<i32> {
    let s = price_to_sqrt_price(p, a, b)?;
    if s == tick_to_sqrt_price(MAX_TICK)? {
        Ok(MAX_TICK)
    } else {
        sqrt_price_to_tick(&s)
    }
}
pub fn in_range(t: i32, lower: i32, upper: i32) -> bool {
    (lower..upper).contains(&t)
}
pub(crate) fn delta(a: &Int, b: &Int, l: u128, zero: bool, up: bool, width: usize) -> Result<Int> {
    if a <= &Int::ZERO || b <= &Int::ZERO {
        return Err("Sqrt price must be positive");
    }
    let diff = (a.max(b) - a.min(b)) * l;
    Ok(if zero {
        div(diff << width, a * b, up)
    } else {
        div(diff, pow2(width), up)
    })
}
pub fn amount0_delta(a: &Int, b: &Int, l: u128, up: bool) -> Result<Int> {
    delta(a, b, l, true, up, 96)
}
pub fn amount1_delta(a: &Int, b: &Int, l: u128, up: bool) -> Result<Int> {
    delta(a, b, l, false, up, 96)
}

pub fn next_sqrt_price(p: &Int, l: u128, amount: &Int, down: bool, input: bool) -> Result<Int> {
    if p <= &Int::ZERO || l == 0 {
        return Err("Sqrt price and liquidity must be positive");
    }
    if amount < &Int::ZERO {
        return Err("Negative amount");
    }
    if amount == &Int::ZERO {
        return Ok(p.clone());
    }
    if input == down {
        let n = Int::from(l) << 96usize;
        let product = p * amount;
        if input && (&n + &product).bits() > 256 {
            return Ok(div(n.clone(), n / p + amount, true));
        }
        if !input && (product.bits() > 256 || product >= n) {
            return Err("Swap output exceeds the pool");
        }
        Ok(div(
            &n * p,
            if input { n + product } else { n - product },
            true,
        ))
    } else {
        let q = div(amount << 96, l.into(), !input);
        if input {
            let next = p + q;
            if next.bits() > 160 {
                return Err("Sqrt price out of range");
            }
            Ok(next)
        } else if p <= &q {
            Err("Swap output exceeds the pool")
        } else {
            Ok(p - q)
        }
    }
}
#[derive(Debug)]
pub struct Step {
    pub sqrt_price: Int,
    pub amount_in: Int,
    pub amount_out: Int,
    pub fee_amount: Int,
}
pub fn compute_swap_step(
    p: &Int,
    target: &Int,
    l: u128,
    remaining: &Int,
    fee: u32,
) -> Result<Step> {
    if fee > MILLION {
        return Err("Fee out of range");
    }
    let down = p >= target;
    let input = remaining >= &Int::ZERO;
    let available = if input {
        remaining * (MILLION - fee) / MILLION
    } else {
        -remaining
    };
    let required = delta(p, target, l, input == down, input, 96)?;
    let next = if available >= required {
        target.clone()
    } else {
        next_sqrt_price(p, l, &available, down, input)?
    };
    let amount_in = delta(p, &next, l, down, true, 96)?;
    let mut amount_out = delta(p, &next, l, !down, false, 96)?;
    if !input {
        amount_out = amount_out.min(available)
    }
    let fee_amount = if input && &next != target {
        remaining - &amount_in
    } else if fee == MILLION {
        amount_in.clone()
    } else {
        div(&amount_in * fee, (MILLION - fee).into(), true)
    };
    Ok(Step {
        sqrt_price: next,
        amount_in,
        amount_out,
        fee_amount,
    })
}
#[derive(Debug)]
pub struct State {
    pub sqrt_price: Int,
    pub tick: i32,
    pub liquidity: u128,
}
#[derive(Debug)]
pub struct Quote {
    pub state: State,
    pub amount_in: Int,
    pub amount_out: Int,
}
/// O(log n + crossed) for n sorted initialized ticks. Positive amounts specify exact input.
pub fn quote_swap(
    mut state: State,
    ticks: &[(i32, i128)],
    fee: u32,
    down: bool,
    mut remaining: Int,
    limit: Int,
) -> Result<Quote> {
    if remaining == Int::ZERO {
        return Err("Swap amount must not be zero");
    }
    if if down {
        limit >= state.sqrt_price || limit <= tick_to_sqrt_price(MIN_TICK)?
    } else {
        limit <= state.sqrt_price || limit >= tick_to_sqrt_price(MAX_TICK)?
    } {
        return Err("Sqrt price limit on the wrong side or out of range");
    }
    let input = remaining > Int::ZERO;
    let mut i = ticks.partition_point(|t| t.0 <= state.tick);
    let (mut amount_in, mut amount_out) = (Int::ZERO, Int::ZERO);
    while remaining != Int::ZERO && state.sqrt_price != limit {
        let next = if down {
            i.checked_sub(1).and_then(|j| ticks.get(j))
        } else {
            ticks.get(i)
        };
        let boundary = next.map_or(if down { MIN_TICK } else { MAX_TICK }, |t| t.0);
        let price = tick_to_sqrt_price(boundary)?;
        let target = if down {
            (&price).max(&limit)
        } else {
            (&price).min(&limit)
        };
        if (down && target > &state.sqrt_price) || (!down && target < &state.sqrt_price) {
            return Err("Inconsistent tick order");
        }
        let step = compute_swap_step(&state.sqrt_price, target, state.liquidity, &remaining, fee)?;
        let paid = step.amount_in + step.fee_amount;
        if input {
            remaining -= &paid
        } else {
            remaining += &step.amount_out
        }
        amount_in += paid;
        amount_out += step.amount_out;
        if step.sqrt_price == price {
            if let Some(&(_, net)) = next {
                let l = Int::from(state.liquidity);
                state.liquidity = if down { l - net } else { l + net }
                    .try_into()
                    .map_err(|_| "Liquidity out of range")?;
                if down { i -= 1 } else { i += 1 }
            }
            state.tick = boundary - i32::from(down);
        } else if step.sqrt_price != state.sqrt_price {
            state.tick = sqrt_price_to_tick(&step.sqrt_price)?
        }
        state.sqrt_price = step.sqrt_price;
    }
    Ok(Quote {
        state,
        amount_in,
        amount_out,
    })
}
pub fn swap_flow(a: Int, b: Int) -> Result<(bool, Int, Int)> {
    if a > Int::ZERO && b <= Int::ZERO {
        Ok((true, a, -b))
    } else if b > Int::ZERO && a <= Int::ZERO {
        Ok((false, b, -a))
    } else {
        Err("Swap amounts must have opposite signs")
    }
}
pub fn singleton_swap_flow(a: Int, b: Int) -> Result<(bool, Int, Int)> {
    swap_flow(-a, -b)
}
