//! `GET /v1/pools/{pool}/range-estimate`: how a price range would have done over the past days, replayed from the
//! pool's stored swaps. Always an estimate; a window the stored swaps cannot back answers `unavailable` with the reason.
use std::collections::HashMap;

use axum::{
    extract::{Path, RawQuery, State, rejection::PathRejection},
    http::HeaderMap,
    response::Response,
};
use invictus_protocols::{
    Int, Ratio,
    tick::{MAX_TICK, MIN_TICK, amount0_delta, amount1_delta, price_to_tick, tick_to_sqrt_price},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    candles::DAY,
    http::{Policy, Problem},
    input::Input,
    measurement::{Measured, nonnegative_integer, unavailable},
    path::{self, StoredPool},
    ratio,
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "estimatePoolRange",
    max_age: 60,
    stale: 0,
};
const YEAR: i64 = 31_536_000;
const PPB: u32 = 1_000_000_000;
/// The liquidity the notional deposit is scaled from; any positive value gives the same result to rounding.
const REFERENCE: u128 = 1 << 64;

const POOL: &str = "
SELECT p.family, p.tick_spacing, t0.decimals AS decimals0, t1.decimals AS decimals1,
       pc.base_token_id = p.token0_id AS base_is_token0, coalesce(ps.fee_ppb, p.fee_ppb) AS fee_ppb
FROM market.pools p
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
LEFT JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
WHERE p.pool_id = $1::bigint";
/// The state the window starts from: the pool's last swap at or before its start.
const START: &str = "
SELECT tick, sqrt_price::text AS sqrt_price FROM market.swaps
WHERE pool_id = $1::bigint AND block_time <= to_timestamp($2::bigint)
ORDER BY block_time DESC, block_number DESC, tx_index DESC, event_index DESC LIMIT 1";
/// The window's swaps in chain order, one more than the bound, so a window over it is told apart from one at it.
const SWAPS: &str = "
SELECT extract(epoch FROM block_time)::bigint AS time, amount0::text, amount1::text, tick,
       sqrt_price::text AS sqrt_price, liquidity::text, fee_ppb
FROM market.swaps
WHERE pool_id = $1::bigint AND block_time > to_timestamp($2::bigint) AND block_time <= to_timestamp($3::bigint)
ORDER BY block_time, block_number, tx_index, event_index LIMIT $4::bigint";

#[derive(Deserialize)]
struct Pool {
    family: String,
    tick_spacing: Option<i32>,
    decimals0: Option<u8>,
    decimals1: Option<u8>,
    base_is_token0: Option<bool>,
    fee_ppb: Option<u32>,
}

#[derive(Deserialize)]
struct Start {
    tick: Option<i32>,
    sqrt_price: Option<String>,
}

/// Signed amounts from the pool's view, and the state after the swap.
#[derive(Deserialize)]
struct Swap {
    time: i64,
    amount0: String,
    amount1: String,
    tick: Option<i32>,
    sqrt_price: Option<String>,
    liquidity: Option<String>,
    fee_ppb: Option<u32>,
}

struct Query {
    low: String,
    high: String,
    days: i64,
}

fn parse_query(raw: Option<&str>) -> Result<(Query, Value), Problem> {
    let mut input = Input::query(raw)?;
    let (low, high) = (input.decimal("low"), input.decimal("high"));
    let days = input.integer("lookbackDays", 1, 90, 30);
    let parsed = input.finish()?;
    let (low, high) = low.zip(high).ok_or_else(|| Problem::invalid(Vec::new()))?;
    Ok((Query { low, high, days }, parsed))
}

fn broken<E>(_: E) -> ReadError {
    ReadError::InvalidOutput
}

/// The ticks of the asked prices (one base token in the quote token), widened to the pool's spacing.
fn ticks(pool: &Pool, query: &Query) -> Result<Range, ReadError> {
    let (Some(spacing), Some(decimals0), Some(decimals1), Some(base_is_token0)) = (
        pool.tick_spacing.filter(|spacing| *spacing > 0),
        pool.decimals0,
        pool.decimals1,
        pool.base_is_token0,
    ) else {
        return Err(Problem::unavailable(
            "The pool state or its token decimals are not stored yet",
        )
        .into());
    };
    let (lower, upper) = bounds(
        spacing,
        decimals0,
        decimals1,
        base_is_token0,
        &query.low,
        &query.high,
    )?;
    Ok(Range {
        lower,
        upper,
        decimals1,
    })
}

pub(super) fn bounds(
    spacing: i32,
    decimals0: u8,
    decimals1: u8,
    base_is_token0: bool,
    low: &str,
    high: &str,
) -> Result<(i32, i32), ReadError> {
    let (low, high) = (ratio::read(low)?, ratio::read(high)?);
    if low.numerator <= Int::ZERO || !ratio::less(&low, &high) {
        return Err(
            Problem::unanswerable("The range must have a positive low below its high").into(),
        );
    }
    let (low, high) = if base_is_token0 {
        (low, high)
    } else {
        (ratio::inverse(&high)?, ratio::inverse(&low)?)
    };
    let tick = |price: &Ratio| {
        price_to_tick(price, decimals0, decimals1)
            .map_err(|_| Problem::unanswerable("The range is outside the prices the pool can have"))
    };
    let lower = (tick(&low)?.div_euclid(spacing) * spacing).max(MIN_TICK);
    let upper = -(-tick(&high)?).div_euclid(spacing) * spacing;
    let upper = upper.min(MAX_TICK);
    let upper = if upper > lower {
        upper
    } else {
        lower + spacing
    };
    // At the end of the grid a spacing can pass the last tick, where a pool holds no position.
    if upper > MAX_TICK {
        return Err(
            Problem::unanswerable("The range is outside the prices the pool can have").into(),
        );
    }
    Ok((lower, upper))
}

struct Range {
    lower: i32,
    upper: i32,
    decimals1: u8,
}

/// Token1 base units per token0 base unit at a square-root price, over `2^192`.
fn worth(amount0: &Int, amount1: &Int, root: &Int) -> Int {
    amount0 * root * root + (amount1 << 192_usize)
}

/// What the replay gives, exact.
struct Outcome {
    in_range: Ratio,
    fee_apr: Ratio,
    versus_hold: Ratio,
}

/// Replays the stored swaps over a range. The position is sized at the window's start from the notional deposit, one
/// whole token1, split at the start price. Each swap whose tick after it is inside earns its input times its fee rate
/// times `L / (L_swap + L)`, where `L_swap` is the liquidity stored with that swap, rounded down for each token and swap.
/// The share of time in range holds the tick after each swap until the next; a swap that crosses ticks counts at its
/// end state. Nothing is interpolated: what is missing makes the answer unavailable. O(swaps).
fn replay(
    pool: &Pool,
    range: &Range,
    start: Option<&Start>,
    swaps: &[Swap],
    (from, to): (i64, i64),
    max_swaps: usize,
) -> Result<Result<Outcome, &'static str>, ReadError> {
    let Some((mut tick, start)) = start.and_then(|start| start.tick.zip(start.sqrt_price.as_ref()))
    else {
        return Ok(Err(
            "the pool has no stored swap before the window to start from",
        ));
    };
    if swaps.len() > max_swaps {
        return Ok(Err("the window holds more swaps than one estimate replays"));
    }
    let start = ratio::integer(start)?;
    let edge = |tick| tick_to_sqrt_price(tick).map_err(broken);
    let (lower, upper) = (edge(range.lower)?, edge(range.upper)?);
    // What a liquidity holds at a price inside or outside the range, rounded down.
    let holdings = |liquidity: u128, root: &Int| -> Result<(Int, Int), ReadError> {
        let at = root.clamp(&lower, &upper);
        Ok((
            amount0_delta(at, &upper, liquidity, false).map_err(broken)?,
            amount1_delta(&lower, at, liquidity, false).map_err(broken)?,
        ))
    };
    let (reference0, reference1) = holdings(REFERENCE, &start)?;
    let reference = worth(&reference0, &reference1, &start);
    let notional = Int::from(10).pow(range.decimals1.into());
    if reference == Int::ZERO {
        return Ok(Err(
            "the range is too narrow at this price to hold a deposit",
        ));
    }
    let liquidity = ((notional * REFERENCE) << 192_usize) / reference;
    if liquidity == Int::ZERO {
        return Ok(Err("the deposit is too small for this range"));
    }
    let own = u128::try_from(&liquidity).map_err(broken)?;
    let deposit = holdings(own, &start)?;

    let inside = |tick: i32| (range.lower..range.upper).contains(&tick);
    let (mut fees0, mut fees1) = (Int::ZERO, Int::ZERO);
    let (mut seconds, mut at, mut root) = (0, from, start.clone());
    for swap in swaps {
        let (Some(after), Some(price), Some(in_force)) =
            (swap.tick, &swap.sqrt_price, &swap.liquidity)
        else {
            return Ok(Err(
                "a swap in the window has no stored tick, price or liquidity",
            ));
        };
        if swap.time < at {
            return Err(ReadError::InvalidOutput);
        }
        if inside(tick) {
            seconds += swap.time - at;
        }
        at = swap.time;
        tick = after;
        root = ratio::integer(price)?;
        if !inside(tick) {
            continue;
        }
        let Some(fee) = swap.fee_ppb.or(pool.fee_ppb) else {
            return Ok(Err("the pool has no stored fee"));
        };
        let shared = ratio::integer(in_force)? + &liquidity;
        let share = |amount: &str| -> Result<Int, ReadError> {
            let paid = ratio::integer(amount)?.max(Int::ZERO);
            Ok(paid * fee / PPB * &liquidity / &shared)
        };
        fees0 += share(&swap.amount0)?;
        fees1 += share(&swap.amount1)?;
    }
    if inside(tick) {
        seconds += to - at;
    }

    let end = holdings(own, &root)?;
    let held = worth(&deposit.0, &deposit.1, &root);
    let kept = worth(&(&end.0 + &fees0), &(&end.1 + &fees1), &root);
    let earned = worth(&fees0, &fees1, &root);
    let started = worth(&deposit.0, &deposit.1, &start);
    if started == Int::ZERO || held == Int::ZERO {
        return Ok(Err("the deposit has no worth to compare"));
    }
    Ok(Ok(Outcome {
        in_range: ratio::percent(seconds.into(), (to - from).into())?,
        fee_apr: ratio::percent(earned * YEAR, started * (to - from))?,
        versus_hold: ratio::percent(kept - &held, held)?,
    }))
}

async fn read(state: super::State, pool: StoredPool, query: Query) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let (max_swaps, kept) = (settings.market.seconds_max_swaps, settings.market.swap_days);
    let to = unix_seconds()?;
    let from = to - query.days * DAY;
    let id = || Param::Integer(pool.pool_id);
    let limit = i64::try_from(max_swaps + 1).map_err(broken)?;
    let window = [from, to, limit].map(Param::Integer).to_vec();
    let [pool, start, swaps] = state
        .store
        .read([
            Statement::new(POOL, vec![id()]),
            Statement::new(START, vec![id(), Param::Integer(from)]),
            Statement::new(SWAPS, [vec![id()], window].concat()),
        ])
        .await?;
    let pool = parse::<Pool>(&pool)?
        .pop()
        .ok_or_else(|| Problem::not_found("No such pool"))?;
    if pool.family != "tick" {
        return Err(Problem::unavailable(
            "This pool has no tick grid; its range is not estimated yet",
        )
        .into());
    }
    let range = ticks(&pool, &query)?;
    let replayed = if query.days > kept {
        Err(format!("swaps are kept for {kept} days"))
    } else {
        let start = parse::<Start>(&start)?.pop();
        replay(
            &pool,
            &range,
            start.as_ref(),
            &parse(&swaps)?,
            (from, to),
            max_swaps,
        )?
        .map_err(str::to_owned)
    };
    let observed_at = nonnegative_integer(to)?;
    let figure = |pick: fn(&Outcome) -> &Ratio| match &replayed {
        Ok(outcome) => Ok(Measured::Exact {
            value: ratio::write(pick(outcome), 4)?,
            observed_at,
        }),
        Err(reason) => unavailable(reason),
    };
    Ok(json!({
        "low": query.low,
        "high": query.high,
        "lookbackDays": query.days,
        "label": "estimate from past data",
        "inRangePercent": figure(|outcome| &outcome.in_range)?,
        "feeAprPercent": figure(|outcome| &outcome.fee_apr)?,
        "versusHoldPercent": figure(|outcome| &outcome.versus_hold)?,
        "asOf": to,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = parse_query(raw.as_deref());
    path::answer_query(state, path, query, &headers, POLICY, read).await
}
