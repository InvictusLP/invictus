//! `GET /v1/pools/{pool}/swap-quote`: what a swap of the pool's own two tokens would do now, from the stored state and
//! the pool's own math in process. A swap this cannot vouch for is refused, 400 for the request and 503 for the stored
//! data, never a guess. A figure without a stored source is `unavailable` with the reason.
use std::{borrow::Cow, collections::HashMap, sync::Arc};

use axum::{
    extract::{Path, RawQuery, State, rejection::PathRejection},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use invictus_protocols::{
    Int, Ratio,
    meteora::damm,
    product::amount_out,
    raydium::{clmm, cpmm},
    tick::{self, MAX_TICK, MIN_TICK, quote_swap, tick_to_sqrt_price},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use super::{
    REQUEST_LIMIT, ReadError,
    card::{StoredPrice, StoredToken, price},
    depth::Distribution,
    http::{Policy, Problem, cached_as},
    input::Input,
    measurement::{Freshness, Measured, nonnegative_integer, unavailable},
    path::{self, StoredPool},
    ratio,
    settings::Values,
    store::{Param, Statement, parse},
    unix_seconds,
};

pub(super) mod zap;

const POLICY: Policy = Policy {
    operation: "quoteSwap",
    max_age: 5,
    stale: 0,
};
const PPB: u32 = 1_000_000_000;
const PPB_PER_PIP: u32 = 1_000;
const VERIFIED: [&str; 2] = ["trusted", "community_verified"];
const READ: &str = "
SELECT p.family, p.curve, p.tick_spacing, pd.block_number AS depth_block, ps.revision, pd.revision AS depth_revision,
       ch.caip2, pr.slug AS protocol, v.slug AS variant,
       ps.fee_ppb, ps.sqrt_price::text AS sqrt_price, ps.tick, ps.liquidity::text AS liquidity,
       ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1, ps.extra, ps.block_number AS state_block,
       extract(epoch FROM ps.block_time)::bigint AS state_at, c.base_token_id = p.token0_id AS base_is_token0,
       pd.state AS depth_state, pd.reason AS depth_reason, pd.grid, pd.points,
       encode(bt.address, 'hex') AS base_address, bt.symbol AS base_symbol, bt.name AS base_name,
       bt.logo_url AS base_logo, bt.decimals AS base_decimals, bt.trust_tier AS base_trust,
       bt.fee_category AS category,
       bp.price_usd::text AS base_price, bp.state AS base_price_state, bp.reason AS base_price_reason,
       extract(epoch FROM bp.observed_at)::bigint AS base_price_at,
       encode(qt.address, 'hex') AS quote_address, qt.symbol AS quote_symbol, qt.name AS quote_name,
       qt.logo_url AS quote_logo, qt.decimals AS quote_decimals, qt.trust_tier AS quote_trust,
       qp.price_usd::text AS quote_price, qp.state AS quote_price_state, qp.reason AS quote_price_reason,
       extract(epoch FROM qp.observed_at)::bigint AS quote_price_at
FROM market.pools p
JOIN network.chains ch ON ch.chain_no = p.chain_no
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
JOIN market.pool_cards c ON c.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = c.base_token_id
JOIN asset.tokens qt ON qt.token_id = c.quote_token_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
WHERE p.pool_id = $1::bigint";

#[derive(Deserialize)]
struct Row {
    family: String,
    tick_spacing: Option<i32>,
    depth_block: Option<u64>,
    revision: Option<i64>,
    depth_revision: Option<i64>,
    curve: Option<String>,
    caip2: String,
    protocol: String,
    variant: String,
    fee_ppb: Option<u32>,
    sqrt_price: Option<String>,
    tick: Option<i32>,
    liquidity: Option<String>,
    reserve0: Option<String>,
    reserve1: Option<String>,
    /// What a protocol keeps beside the columns: status, open time and fee settings.
    extra: Value,
    /// The slot of the stored state.
    state_block: Option<u64>,
    state_at: Option<i64>,
    base_is_token0: bool,
    #[serde(flatten)]
    depth: Distribution,
    base_address: Option<String>,
    base_symbol: Option<String>,
    base_name: Option<String>,
    base_logo: Option<String>,
    base_decimals: Option<u8>,
    base_trust: String,
    category: Option<String>,
    base_price: Option<String>,
    base_price_state: Option<String>,
    base_price_reason: Option<String>,
    base_price_at: Option<i64>,
    quote_address: Option<String>,
    quote_symbol: Option<String>,
    quote_name: Option<String>,
    quote_logo: Option<String>,
    quote_decimals: Option<u8>,
    quote_trust: String,
    #[serde(flatten)]
    quote: StoredPrice,
}

struct Query {
    sells_base: bool,
    /// Only the pool's own two tokens are named.
    own_tokens: bool,
    amount: Int,
    /// `None` is the default of the token's category.
    slippage: Option<String>,
}

fn parse_query(raw: Option<&str>) -> Result<(Query, Value), Problem> {
    let mut input = Input::query(raw)?;
    let sell = input.choice("sell", &["base", "quote"], Some("quote"));
    let pay = input.text("pay", 1, 64, None);
    let receive = input.text("receive", 1, 64, None);
    let counter = input.choice("counter", &["quote", "native", "stable"], Some("quote"));
    let amount = input.units("amount");
    let slippage = input.slippage("slippage");
    input.choice("speed", &["standard", "fast", "turbo"], Some("standard"));
    let parsed = input.finish()?;
    let query = Query {
        sells_base: sell == Some("base"),
        own_tokens: pay.is_none() && receive.is_none() && counter == Some("quote"),
        amount: amount.ok_or_else(|| Problem::invalid(Vec::new()))?,
        slippage,
    };
    Ok((query, parsed))
}

/// The stored data cannot back a quote.
fn no_data(reason: impl Into<Cow<'static, str>>) -> ReadError {
    Problem::unavailable(reason).into()
}

/// The request cannot be quoted.
fn no_quote(reason: &'static str) -> ReadError {
    Problem::unanswerable(reason).into()
}

fn refused(reason: &'static str) -> ReadError {
    no_data(format!("This pool cannot be quoted: {reason}"))
}

fn too_large() -> ReadError {
    no_data("The amount is more than the pool's stored liquidity can take")
}

const NO_STATE: &str = "The pool state is not stored yet";
const NO_FEES: &str = "The pool's fee settings are not stored yet";

struct Swapped {
    out: Int,
    /// How far the seller's price moved, the fee apart, in percent.
    impact: Ratio,
    fee: Int,
    fee_on_input: bool,
    fee_percent: Ratio,
}

/// The move from `before` to `after`, two prices of token0 over one denominator, in percent of the seller's price.
fn impact(before: Int, after: Int, sells_token0: bool) -> Result<Ratio, ReadError> {
    let (low, high) = if before < after {
        (&before, &after)
    } else {
        (&after, &before)
    };
    let moved = high - low;
    ratio::percent(moved, if sells_token0 { before } else { after })
}

fn at_rate(fee_ppb: u32) -> Ratio {
    Ratio {
        numerator: fee_ppb.into(),
        denominator: 10_000_000.into(),
    }
}

fn rate_fee(amount: &Int, fee_ppb: u32) -> Int {
    amount * (fee_ppb / PPB_PER_PIP) / (PPB / PPB_PER_PIP)
}

fn extra<T: DeserializeOwned>(row: &Row) -> Result<T, ReadError> {
    T::deserialize(&row.extra).map_err(|_| no_data(NO_FEES))
}

/// A stored count kept as text.
fn count(text: &str) -> Result<u64, ReadError> {
    text.parse()
        .ok()
        .filter(|_| text.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(|| no_data(NO_FEES))
}

/// A Solana pool's square-root price, which the state keeps shifted to Q96, exactly.
fn root_x64(text: &str) -> Result<Int, ReadError> {
    let stored = ratio::units(text)?;
    let root: Int = &stored >> 32_usize;
    if &root << 32_usize != stored {
        return Err(no_data("The stored pool price is not readable"));
    }
    Ok(root)
}

/// A tick pool crosses every initialised tick as the pool does.
fn tick_swap(row: &Row, down: bool, amount: &Int, fee_ppb: u32) -> Result<Swapped, ReadError> {
    let (Some(root), Some(tick), Some(liquidity)) = (&row.sqrt_price, row.tick, &row.liquidity)
    else {
        return Err(no_data(NO_STATE));
    };
    let ticks = row.depth.ticks()?;
    let before = ratio::units(root)?;
    let end = |tick| tick_to_sqrt_price(tick).map_err(|_| ReadError::InvalidOutput);
    let limit = if down {
        end(MIN_TICK)? + 1
    } else {
        end(MAX_TICK)? - 1
    };
    let state = tick::State {
        sqrt_price: before.clone(),
        tick,
        liquidity: liquidity
            .parse()
            .map_err(|_| no_data("The stored pool state cannot be swapped against"))?,
    };
    let fee = fee_ppb / PPB_PER_PIP;
    let quote = quote_swap(state, &ticks, fee, down, amount.clone(), limit)
        .map_err(|_| no_data("The stored pool state cannot be swapped against"))?;
    if quote.amount_in < *amount {
        return Err(too_large());
    }
    let after = &quote.state.sqrt_price;
    Ok(Swapped {
        out: quote.amount_out,
        impact: impact(&before * &before, after * after, down)?,
        fee: rate_fee(amount, fee_ppb),
        fee_on_input: true,
        fee_percent: at_rate(fee_ppb),
    })
}

fn reserves(row: &Row, reason: &'static str) -> Result<[Int; 2], ReadError> {
    match (&row.reserve0, &row.reserve1) {
        (Some(reserve0), Some(reserve1)) => Ok([ratio::units(reserve0)?, ratio::units(reserve1)?]),
        _ => Err(no_data(reason)),
    }
}

/// A constant-product pair's `getAmountOut` on the stored reserves. The impact is how far the spot price moves once the
/// input less the fee is in, `1 − ((rOut − out)·rIn) / ((rIn + kept)·rOut)`.
fn reserve_swap(row: &Row, down: bool, amount: &Int, fee_ppb: u32) -> Result<Swapped, ReadError> {
    if row.curve.as_deref() == Some("stable") {
        return Err(no_data("A stable-curve pool is not quoted yet"));
    }
    let [reserve0, reserve1] = reserves(row, "The pool reserves are not stored yet")?;
    let (held_in, held_out) = if down {
        (reserve0, reserve1)
    } else {
        (reserve1, reserve0)
    };
    if held_in == Int::ZERO || held_out == Int::ZERO {
        return Err(no_data("The pool holds no reserve to swap against"));
    }
    let out = amount_out(amount.clone(), held_in.clone(), held_out.clone(), fee_ppb)
        .map_err(|_| ReadError::InvalidOutput)?;
    let less = PPB.checked_sub(fee_ppb).ok_or(ReadError::InvalidOutput)?;
    let before = &held_out * (&held_in * PPB + amount * less);
    let after = (&held_out - &out) * &held_in * PPB;
    Ok(Swapped {
        impact: ratio::percent(&before - after, before)?,
        out,
        fee: rate_fee(amount, fee_ppb),
        fee_on_input: true,
        fee_percent: at_rate(fee_ppb),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CpmmExtra {
    status: u8,
    open_time: String,
    token0_program: String,
    token1_program: String,
    creator_fee_rate: String,
    enable_creator_fee: bool,
    creator_fee_on: u8,
}

/// A Raydium constant-product pool: the program's `swap_base_input` over the stored reserves, which are the vaults less
/// the fees the pool holds.
fn cpmm_swap(row: &Row, down: bool, amount: &Int, now: u64) -> Result<Swapped, ReadError> {
    let [reserve0, reserve1] = reserves(row, NO_STATE)?;
    let extra: CpmmExtra = extra(row)?;
    let fee_ppb = row
        .fee_ppb
        .filter(|fee| fee % PPB_PER_PIP == 0 && extra.creator_fee_on <= 2)
        .ok_or_else(|| no_data(NO_FEES))?;
    let creator_fee_rate = count(&extra.creator_fee_rate)?;
    let curve = cpmm::Curve {
        status: extra.status,
        open_time: count(&extra.open_time)?,
        programs: [&extra.token0_program, &extra.token1_program],
        reserves: [reserve0.clone(), reserve1.clone()],
        trade_fee_rate: (fee_ppb / PPB_PER_PIP).into(),
        creator_fee_rate: if extra.enable_creator_fee {
            creator_fee_rate
        } else {
            0
        },
        creator_fee_on: extra.creator_fee_on,
    };
    let quote = cpmm::quote_base_input(&curve, amount, down, now).map_err(refused)?;
    let (fee, gross) = if quote.creator_on_input {
        (
            &quote.trade_fee + &quote.creator_fee,
            quote.amount_out.clone(),
        )
    } else {
        (quote.trade_fee, &quote.amount_out + &quote.creator_fee)
    };
    // The input less its fees enters the reserve; the output before the creator's fee leaves it.
    let kept = amount - &fee;
    let (after0, after1) = if down {
        (&reserve0 + kept, &reserve1 - gross)
    } else {
        (&reserve0 - gross, &reserve1 + kept)
    };
    Ok(Swapped {
        out: quote.amount_out,
        impact: impact(&reserve1 * after0, after1 * &reserve0, down)?,
        fee_percent: ratio::percent(fee.clone(), amount.clone())?,
        fee,
        fee_on_input: true,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DammExtra {
    sqrt_min_price: String,
    sqrt_max_price: String,
    activation_point: String,
    activation_type: u8,
    pool_status: u8,
    #[serde(rename = "tokenAFlag")]
    token_a_flag: u8,
    #[serde(rename = "tokenBFlag")]
    token_b_flag: u8,
    collect_fee_mode: u8,
    fee_version: u8,
    dynamic_fee: bool,
    number_of_period: u64,
    protocol_fee_percent: u8,
}

/// A Meteora DAMM v2 pool: its own `get_swap_result_from_exact_input` with the base fee the indexer kept.
fn damm_swap(row: &Row, down: bool, amount: &Int, now: u64) -> Result<Swapped, ReadError> {
    let (Some(root), Some(liquidity)) = (&row.sqrt_price, &row.liquidity) else {
        return Err(no_data(NO_STATE));
    };
    let extra: DammExtra = extra(row)?;
    let fee_ppb = row
        .fee_ppb
        .filter(|_| extra.activation_type <= 1 && extra.protocol_fee_percent <= 100)
        .ok_or_else(|| no_data(NO_FEES))?;
    let bound = |text: &str| ratio::units(text).map_err(|_| no_data(NO_FEES));
    let before = root_x64(root)?;
    let curve = damm::Curve {
        liquidity: ratio::units(liquidity)?,
        sqrt_price: before.clone(),
        sqrt_min_price: bound(&extra.sqrt_min_price)?,
        sqrt_max_price: bound(&extra.sqrt_max_price)?,
        activation_point: count(&extra.activation_point)?,
        pool_status: extra.pool_status,
        token_flags: [extra.token_a_flag, extra.token_b_flag],
        collect_fee_mode: extra.collect_fee_mode,
        fee_version: extra.fee_version,
        fee_numerator: fee_ppb.into(),
        number_of_period: extra.number_of_period,
        dynamic_fee: extra.dynamic_fee,
    };
    // An activation by slot is compared with the slot of the stored state; one by time with the clock.
    let point = if extra.activation_type == 0 {
        row.state_block.unwrap_or(0)
    } else {
        now
    };
    let quote = damm::quote_exact_in(&curve, amount, down, point).map_err(refused)?;
    let after = &quote.sqrt_price;
    Ok(Swapped {
        impact: impact(&before * &before, after * after, down)?,
        out: quote.amount_out,
        fee: quote.fee,
        fee_on_input: quote.fee_on_input,
        fee_percent: at_rate(fee_ppb),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClmmExtra {
    status: u8,
    open_time: String,
    fee_on: u8,
    has_dynamic_fee: bool,
    tick_spacing: u16,
}

/// A Raydium concentrated pool: the program's `swap` over every stored initialised tick (the indexer stores a
/// distribution only when it is whole).
fn clmm_swap(row: &Row, down: bool, amount: &Int, now: u64) -> Result<Swapped, ReadError> {
    let (Some(root), Some(tick), Some(liquidity)) = (&row.sqrt_price, row.tick, &row.liquidity)
    else {
        return Err(no_data(NO_STATE));
    };
    let extra: ClmmExtra = extra(row)?;
    let fee_ppb = row
        .fee_ppb
        .filter(|fee| {
            fee % PPB_PER_PIP == 0
                && extra.fee_on <= 2
                && (1..=32_767).contains(&extra.tick_spacing)
        })
        .ok_or_else(|| no_data(NO_FEES))?;
    let open_time = count(&extra.open_time)?;
    let ticks = row.depth.ticks()?;
    let before = root_x64(root)?;
    let curve = clmm::Curve {
        status: extra.status,
        open_time,
        fee_on: extra.fee_on,
        has_dynamic_fee: extra.has_dynamic_fee,
        tick_spacing: extra.tick_spacing,
        trade_fee_rate: fee_ppb / PPB_PER_PIP,
        sqrt_price_x64: u128::try_from(&before).map_err(|_| refused("overflow"))?,
        tick,
        liquidity: liquidity.parse().map_err(|_| refused("overflow"))?,
        ticks: &ticks,
    };
    let quote = clmm::quote_exact_input(&curve, amount, down, now).map_err(refused)?;
    if quote.amount_in < *amount {
        return Err(too_large());
    }
    let after = Int::from(quote.sqrt_price_x64);
    Ok(Swapped {
        impact: impact(&before * &before, &after * &after, down)?,
        out: quote.amount_out,
        fee: quote.fee,
        fee_on_input: true,
        fee_percent: at_rate(fee_ppb),
    })
}

/// The swap by the pool's own math. The tick and pair math is Uniswap's: a Solana pool has its own rounding, fees and
/// ranges, so it is quoted only where its own math is ported, never with these.
fn swapped(row: &Row, query: &Query, now: u64) -> Result<Swapped, ReadError> {
    let down = row.base_is_token0 == query.sells_base;
    let amount = &query.amount;
    if row.caip2.starts_with("solana:") {
        return match (row.protocol.as_str(), row.variant.as_str()) {
            ("raydium", "cpmm") => cpmm_swap(row, down, amount, now),
            ("meteora", "damm-v2") => damm_swap(row, down, amount, now),
            _ => clmm_swap(row, down, amount, now),
        };
    }
    let fee_ppb = row.fee_ppb.ok_or(ReadError::InvalidOutput)?;
    if row.family == "reserve" {
        reserve_swap(row, down, amount, fee_ppb)
    } else {
        tick_swap(row, down, amount, fee_ppb)
    }
}

/// Why the pool cannot be quoted before any amount is looked at.
fn quotable(row: &Row) -> Result<(), ReadError> {
    let solana = row.caip2.starts_with("solana:");
    let ported = matches!(
        (row.protocol.as_str(), row.variant.as_str()),
        ("raydium", "cpmm" | "clmm") | ("meteora", "damm-v2")
    );
    if solana && !ported {
        return Err(no_data("Solana pools are not quoted here yet"));
    }
    if !solana && !matches!(row.family.as_str(), "tick" | "reserve") {
        return Err(no_data(
            "This pool has no tick grid or reserves; its swap is not quoted yet",
        ));
    }
    if row.state_at.is_none() {
        return Err(no_data(NO_STATE));
    }
    // A Solana pool checks its own fee settings with the program's math.
    if !solana && row.fee_ppb.is_none_or(|fee| fee % PPB_PER_PIP != 0) {
        return Err(no_data(
            "The pool's fee is not stored as whole hundredths of a basis point",
        ));
    }
    Ok(())
}

/// A symbol as a route's hop shows it.
fn short(symbol: &str) -> String {
    let units: Vec<u16> = symbol.encode_utf16().take(16).collect();
    String::from_utf16_lossy(&units)
}

fn answer(
    row: &Row,
    query: &Query,
    settings: &Values,
    now: i64,
    deposit: Option<&zap::Deposit>,
) -> Result<Value, ReadError> {
    if !query.own_tokens {
        return Err(no_quote(
            "Only a swap of the pool's own two tokens is quoted here",
        ));
    }
    quotable(row)?;
    let (Some(state_at), Some(base_decimals), Some(quote_decimals)) =
        (row.state_at, row.base_decimals, row.quote_decimals)
    else {
        return Err(no_data("A token decimals is not stored yet"));
    };
    let category = row
        .category
        .as_deref()
        .ok_or_else(|| no_data("The token's fee category is not stored yet"))?;
    let chain = super::chain_slug(&row.caip2)?;
    let base = StoredToken {
        address: row.base_address.as_deref(),
        symbol: row.base_symbol.as_deref(),
        name: row.base_name.as_deref(),
        logo: row.base_logo.as_deref(),
        decimals: row.base_decimals,
    };
    let quote = StoredToken {
        address: row.quote_address.as_deref(),
        symbol: row.quote_symbol.as_deref(),
        name: row.quote_name.as_deref(),
        logo: row.quote_logo.as_deref(),
        decimals: row.quote_decimals,
    };
    let (Some(base), Some(quote)) = (base.wire(chain)?, quote.wire(chain)?) else {
        return Err(no_data("A token symbol or name is not stored yet"));
    };
    if query.amount == Int::ZERO {
        return Err(no_quote("The amount must be above zero"));
    }
    let fresh = Freshness::new(now, settings.market.stale_after_seconds)?;
    let observed_at = nonnegative_integer(state_at)?;

    let (default, slippage) = (query.slippage.is_none(), query.slippage.as_deref());
    let slippage = slippage
        .or_else(|| {
            let defaults = &settings.quote.auto_slippage_percent;
            defaults.get(category).map(String::as_str)
        })
        .ok_or(ReadError::InvalidOutput)?;
    let places = settings.market.depth_places;
    let slip = ratio::read(slippage)?;
    if slip.numerator < Int::ZERO || slip.numerator > &slip.denominator * 100_u32 {
        return Err(no_quote("The slippage must be between 0 and 100 percent"));
    }
    let base_price = price(
        row.base_price.as_deref(),
        row.base_price_at,
        row.base_price_state.as_deref(),
        row.base_price_reason.as_deref(),
        fresh,
    )?;
    let side = |token, trust, decimals, price: Measured<String>| -> Result<_, ReadError> {
        Ok((
            token,
            trust,
            decimals,
            price.map(|text| ratio::read(&text))?,
        ))
    };
    let base = side(base, &row.base_trust, base_decimals, base_price)?;
    let quote = side(
        quote,
        &row.quote_trust,
        quote_decimals,
        row.quote.figure(fresh)?,
    )?;
    let (sold, bought) = if query.sells_base {
        (base, quote)
    } else {
        (quote, base)
    };
    let worth = |units: &Int, (_, _, decimals, price): &(_, _, u8, _)| {
        ratio::worth(
            &ratio::tokens(units, *decimals)?,
            observed_at,
            price,
            places,
        )
    };
    let token_amount = |units: &Int, side| -> Result<Value, ReadError> {
        let token = if side { &sold } else { &bought };
        Ok(json!({"token":token.0,"units":units.to_string(),"valueUsd":worth(units,token)?}))
    };
    let route = |out: &Int, fee_percent: &str| {
        json!({
                "source": "pool",
                "hops": [{
                    "protocol": row.protocol,
                    "variant": row.variant,
                    "from": short(&sold.0.symbol),
                    "to": short(&bought.0.symbol),
                    "sharePercent": "100",
                }],
                "compared": [{"source": "pool", "receives": out.to_string(), "feePercent": fee_percent}],
        })
    };
    if let Some(plan) = deposit {
        let mut wire = plan.wire(query, &slip, token_amount, route)?;
        wire["slippagePercent"] = json!(slippage);
        wire["slippageAuto"] = json!(default);
        wire["category"] = json!(category);
        wire["asOf"] = json!(observed_at);
        wire["expiresAt"] = json!(
            (fresh.now + POLICY.max_age).min(observed_at + settings.market.stale_after_seconds)
        );
        return Ok(wire);
    }
    let swapped = swapped(row, query, fresh.now)?;
    let (amount, out) = (&query.amount, &swapped.out);
    if *out <= Int::ZERO {
        return Err(no_quote("The amount is too small to receive anything"));
    }
    // The least out is the amount less the slippage, floored to a base unit.
    let whole = &slip.denominator * 100_u32;
    let minimum = (out * (&whole - &slip.numerator) / whole).to_string();

    let (base_units, quote_units) = if query.sells_base {
        (amount, out)
    } else {
        (out, amount)
    };
    let executed = ratio::multiply(
        &ratio::tokens(quote_units, quote_decimals)?,
        &ratio::inverse(&ratio::tokens(base_units, base_decimals)?)?,
    );
    let unverified: Vec<&str> = [("pays", sold.1), ("receives", bought.1)]
        .into_iter()
        .filter(|(_, trust)| !VERIFIED.contains(&trust.as_str()))
        .map(|(side, _)| side)
        .collect();
    let charged = if swapped.fee_on_input { &sold } else { &bought };
    let fee_percent = ratio::write(&swapped.fee_percent, 4)?;
    Ok(json!({
        "pays": token_amount(amount,true)?,
        "receives": token_amount(out,false)?,
        "minimum": minimum,
        "price": ratio::write(&executed, places)?,
        "priceImpactPercent": fresh.seen(ratio::write(&swapped.impact, 4)?, state_at, false)?,
        "routes": 1,
        "savedUsd": unavailable::<String>("only the pool was asked")?,
        "route": route(out, &fee_percent),
        "slippagePercent": slippage,
        "slippageAuto": default,
        "category": category,
        "unverified": unverified,
        "fees": {
            "networkUsd": unavailable::<String>("no network fee is stored yet")?,
            "swapFeePercent": fee_percent,
            "swapFeeUsd": worth(&swapped.fee, charged)?,
            "swapFeeSymbol": short(&charged.0.symbol),
        },
        "warnings": [],
        "expiresAt": fresh.now + POLICY.max_age,
        "asOf": observed_at,
    }))
}

async fn read(state: super::State, pool: StoredPool, query: Query) -> Result<Value, ReadError> {
    let params = vec![Param::Integer(pool.pool_id)];
    let [rows] = state.store.read([Statement::new(READ, params)]).await?;
    let row = parse::<Row>(&rows)?
        .pop()
        .ok_or_else(|| Problem::not_found("No such pool"))?;
    answer(&row, &query, &state.settings.now(), unix_seconds()?, None)
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = parse_query(raw.as_deref());
    let (path, query, input) = match path::parsed(path, query) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let version = async {
        let revision = path.quote_version(&state.store).await?;
        let epoch = unix_seconds()?.unsigned_abs() / POLICY.max_age;
        Ok::<_, ReadError>(format!("{revision}.{epoch}"))
    };
    let version = match tokio::time::timeout(REQUEST_LIMIT, version).await {
        Ok(Ok(version)) => version,
        Ok(Err(error)) => return Problem::from(error).into_response(),
        Err(_) => return Problem::from(ReadError::Unavailable).into_response(),
    };
    let cache = Arc::clone(&state.cache);
    let build = async {
        let pool = path.find(&state.store).await?;
        read(state, pool, query).await
    };
    cached_as(&cache, &headers, POLICY, &input, &version, build).await
}
