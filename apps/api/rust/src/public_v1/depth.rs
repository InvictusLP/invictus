//! `GET /v1/pools/{pool}/depth`: the pool's liquidity in price bins around its price, from the indexer's state and
//! distribution. A pool without them, or of a family without a stored distribution, has none, and the refusal says why.
use std::{cell::OnceCell, collections::HashMap};

use axum::{
    extract::{Path, State, rejection::PathRejection},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use invictus_protocols::{
    Int, Ratio,
    meteora::dlmm::{bin_price, bin_price_to_price},
    product::{reserve_liquidity, reserve_price},
    tick::{
        MAX_TICK, MIN_TICK, amount0_delta, amount1_delta, sqrt_price_to_price, sqrt_price_to_tick,
        tick_to_price, tick_to_sqrt_price,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    card::StoredPrice,
    http::{Policy, Problem},
    measurement::{Freshness, nonnegative_integer},
    path::PoolPath,
    ratio,
    settings::Market,
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getPoolDepth",
    max_age: 5,
    stale: 30,
};
const MAX_BIN: i32 = 2_000_000;
/// The bounds the writer keeps a distribution within: its JSON text, and its size as `jsonb`.
const MAX_TEXT_BYTES: usize = 196_608;
const MAX_STORED_BYTES: usize = 262_144;
const READ: &str = "
SELECT p.family, p.curve, po.slug AS protocol, v.slug AS variant, p.bin_step, ps.active_bin_id,
       t0.decimals AS decimals0, t1.decimals AS decimals1, pc.base_token_id = p.token0_id AS base_is_token0,
       ps.sqrt_price::text AS sqrt_price, ps.tick, ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1,
       extract(epoch FROM ps.block_time)::bigint AS state_at,
       p.created_block <= least(ps.block_number, pd.block_number) AS from_creation,
       p.family = 'tick' AND p.pool_model <> 'account' AS evm_ticks,
       ps.liquidity::text AS liquidity, pd.state AS depth_state, pd.reason AS depth_reason, pd.grid, pd.points,
       pr.price_usd::text AS quote_price, pr.state AS quote_price_state, pr.reason AS quote_price_reason,
       extract(epoch FROM pr.observed_at)::bigint AS quote_price_at
FROM market.pools p
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols po ON po.protocol_id = v.protocol_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
LEFT JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
LEFT JOIN market.pool_state ps ON ps.pool_id = p.pool_id
LEFT JOIN market.pool_depth pd ON pd.pool_id = p.pool_id
LEFT JOIN asset.prices pr ON pr.token_id = pc.quote_token_id
WHERE p.pool_id = $1::bigint";

#[derive(Deserialize)]
struct Row {
    family: String,
    curve: Option<String>,
    protocol: String,
    variant: String,
    bin_step: Option<u16>,
    active_bin_id: Option<i32>,
    decimals0: Option<u8>,
    decimals1: Option<u8>,
    base_is_token0: Option<bool>,
    sqrt_price: Option<String>,
    tick: Option<i32>,
    liquidity: Option<String>,
    reserve0: Option<String>,
    reserve1: Option<String>,
    state_at: Option<i64>,
    #[serde(flatten)]
    depth: Distribution,
    #[serde(flatten)]
    quote: StoredPrice,
}

/// Net liquidity added when the price crosses the tick upward, in base units; never zero.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct TickPoint {
    tick: i32,
    net: String,
}

/// What a bin holds of token X and of token Y, in base units.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct BinPoint {
    bin: i32,
    x: String,
    y: String,
}

fn none(reason: impl Into<std::borrow::Cow<'static, str>>) -> ReadError {
    Problem::unavailable(reason).into()
}

fn broken<E>(_: E) -> ReadError {
    ReadError::InvalidOutput
}

/// Decimal digits of `id`, with its sign.
fn width(id: i32) -> usize {
    id.to_string().len()
}

/// Whether the ids ascend without a repeat, and the points are within the writer's bounds: `text` and `stored` are what
/// one point takes besides its values.
fn is_kept<T>(
    points: &[T],
    id: fn(&T) -> i32,
    values: fn(&T) -> usize,
    text: usize,
    stored: usize,
) -> bool {
    let sizes = points
        .iter()
        .map(|point| text + width(id(point)) + values(point));
    points.windows(2).all(|pair| id(&pair[0]) < id(&pair[1]))
        && 1 + points.len().max(1) + sizes.sum::<usize>() <= MAX_TEXT_BYTES
        && 8 + points
            .iter()
            .map(|point| stored + values(point))
            .sum::<usize>()
            <= MAX_STORED_BYTES
}

/// A pool's row of `market.pool_depth`.
#[derive(Deserialize)]
pub(super) struct Distribution {
    evm_ticks: bool,
    from_creation: Option<bool>,
    depth_state: Option<String>,
    depth_reason: Option<String>,
    grid: Option<String>,
    points: Value,
    #[serde(skip)]
    ticks: OnceCell<Result<Vec<(i32, i128)>, ReadError>>,
}

impl Distribution {
    /// The points of the wanted grid, or why there are none.
    fn points<T: for<'a> Deserialize<'a>>(&self, grid: &str) -> Result<Vec<T>, ReadError> {
        match self.depth_state.as_deref() {
            None => Err(none("The distribution is not stored yet")),
            Some("unavailable") => {
                Err(none(self.depth_reason.clone().unwrap_or_else(|| {
                    "The distribution is unavailable".to_owned()
                })))
            }
            Some(_) => Vec::<T>::deserialize(&self.points)
                .ok()
                .filter(|_| self.grid.as_deref() == Some(grid))
                .ok_or_else(unreadable),
        }
    }

    /// The net liquidity of every initialised tick, ascending.
    pub(super) fn ticks(&self) -> Result<&[(i32, i128)], ReadError> {
        self.ticks
            .get_or_init(|| self.parse_ticks())
            .as_deref()
            .map_err(Clone::clone)
    }

    fn parse_ticks(&self) -> Result<Vec<(i32, i128)>, ReadError> {
        let points: Vec<TickPoint> = self.points("ticks")?;
        let kept = is_kept(&points, |point| point.tick, |point| point.net.len(), 18, 46);
        points
            .iter()
            .map(|TickPoint { tick, net }| {
                // The text of a nonzero integer within ±(2^127 − 1), as the writer spells it.
                let value: i128 = net.parse().ok()?;
                ((MIN_TICK..=MAX_TICK).contains(tick)
                    && value != 0
                    && value != i128::MIN
                    && value.to_string() == *net)
                    .then_some((*tick, value))
            })
            .collect::<Option<Vec<_>>>()
            .filter(|_| kept)
            .ok_or_else(unreadable)
    }

    pub(super) fn check(
        &self,
        tick: Option<i32>,
        liquidity: Option<&str>,
    ) -> Result<(), ReadError> {
        if !self.evm_ticks || self.depth_state.is_none() {
            return Ok(());
        }
        let ticks = self.ticks()?;
        if self.from_creation != Some(true) {
            return Err(none("incomplete-history"));
        }
        let (Some(tick), Some(liquidity)) = (tick, liquidity) else {
            return Err(none("The pool state is not stored yet"));
        };
        let active = ticks
            .iter()
            .take_while(|(at, _)| *at <= tick)
            .try_fold(0u128, |sum, &(_, net)| sum.checked_add_signed(net));
        if active.is_none_or(|sum| Some(sum) != liquidity.parse().ok()) {
            return Err(none("liquidity-mismatch"));
        }
        Ok(())
    }
}

fn unreadable() -> ReadError {
    none("The stored distribution is not readable")
}

fn outside<E>(_: E) -> ReadError {
    none("The pool price is outside the range depth is shown for")
}

/// One bin: its prices are token1 per token0, and its amounts are what the pool holds there, in base units.
struct Bin {
    low: Ratio,
    high: Ratio,
    amount0: Int,
    amount1: Int,
}

struct Grid {
    kind: &'static str,
    spot: Ratio,
    bins: Vec<Bin>,
    /// Index in `bins` of the bin the price is in.
    active: usize,
}

struct Book {
    root: Int,
    tick: i32,
    /// Net liquidity by tick, ascending.
    nets: Vec<(i32, Int)>,
    spot: Option<Ratio>,
}

fn tick_book(row: &Row) -> Result<Book, ReadError> {
    let (Some(root), Some(tick)) = (&row.sqrt_price, row.tick) else {
        return Err(none("The pool state is not stored yet"));
    };
    let nets = row.depth.ticks()?;
    Ok(Book {
        root: ratio::integer(root)?,
        tick,
        nets: nets.iter().map(|&(at, net)| (at, net.into())).collect(),
        spot: None,
    })
}

/// A constant-product pool is one position over the whole price range holding `L = ⌊√(r0·r1)⌋`, priced at `r1 / r0`. The
/// price shown is that exact ratio, not the rounded root.
fn reserve_book(row: &Row, decimals: (u8, u8)) -> Result<Book, ReadError> {
    if row.curve.as_deref() == Some("stable") {
        return Err(none("A stable-curve pool is not shown as constant product"));
    }
    let (Some(reserve0), Some(reserve1)) = (&row.reserve0, &row.reserve1) else {
        return Err(none("The pool reserves are not stored yet"));
    };
    let (reserve0, reserve1) = (ratio::units(reserve0)?, ratio::units(reserve1)?);
    if reserve0 == Int::ZERO || reserve1 == Int::ZERO {
        return Err(none("The pool holds no reserve"));
    }
    let root = ((&reserve1 << 192_usize) / &reserve0).sqrt();
    let tick = sqrt_price_to_tick(&root).map_err(outside)?;
    let liquidity = reserve_liquidity(reserve0.clone(), reserve1.clone()).map_err(broken)?;
    Ok(Book {
        root,
        tick,
        nets: vec![(MIN_TICK, liquidity.clone()), (MAX_TICK, -liquidity)],
        spot: Some(reserve_price(reserve0, reserve1, decimals.0, decimals.1).map_err(broken)?),
    })
}

/// What the book holds on the ticks `[lower, upper)`: token1 below the price, token0 above it, both across it. Each
/// piece of constant liquidity between two edges is rounded down on its own, so a bin is short of the exact amount by
/// less than one base unit per piece. `next` is the first point not crossed yet, and `liquidity` what is in force.
fn held(
    book: &Book,
    (lower, upper): (i32, i32),
    next: &mut usize,
    liquidity: &mut Int,
) -> Result<(Int, Int), ReadError> {
    let (mut amount0, mut amount1) = (Int::ZERO, Int::ZERO);
    let mut start = lower;
    while start < upper {
        let crossed = book.nets.get(*next).filter(|(tick, _)| *tick < upper);
        let end = crossed.map_or(upper, |(tick, _)| *tick);
        if end > start && *liquidity > Int::ZERO {
            let low = tick_to_sqrt_price(start).map_err(broken)?;
            let high = tick_to_sqrt_price(end).map_err(broken)?;
            let force = u128::try_from(&*liquidity).map_err(broken)?;
            let split = book.root.clone().clamp(low.clone(), high.clone());
            if split > low {
                amount1 += amount1_delta(&low, &split, force, false).map_err(broken)?;
            }
            if split < high {
                amount0 += amount0_delta(&split, &high, force, false).map_err(broken)?;
            }
        }
        start = end;
        if let Some((_, net)) = crossed {
            *liquidity += net;
            *next += 1;
        }
    }
    Ok((amount0, amount1))
}

/// The book in bins of `width` ticks on a grid fixed at tick 0, so the edges do not move with the price, cut at the
/// ends of the tick range. One sweep: O(points + bins).
fn tick_grid(
    book: &Book,
    decimals: (u8, u8),
    width: i32,
    each_side: i32,
) -> Result<Grid, ReadError> {
    let price = |tick| tick_to_price(tick, decimals.0, decimals.1).map_err(broken);
    let at = book.tick.div_euclid(width);
    let first = (at - each_side).max(MIN_TICK.div_euclid(width));
    let last = (at + each_side).min((MAX_TICK - 1).div_euclid(width));
    let from = (first * width).max(MIN_TICK);
    // Every point at or below the first edge has been crossed upward.
    let mut next = book.nets.partition_point(|(tick, _)| *tick <= from);
    let mut liquidity: Int = book.nets[..next].iter().map(|(_, net)| net).sum();
    let mut bins = Vec::new();
    for bin in first..=last {
        let lower = (bin * width).max(MIN_TICK);
        let upper = ((bin + 1) * width).min(MAX_TICK);
        let (amount0, amount1) = held(book, (lower, upper), &mut next, &mut liquidity)?;
        bins.push(Bin {
            low: price(lower)?,
            high: price(upper)?,
            amount0,
            amount1,
        });
    }
    let spot = match &book.spot {
        Some(spot) => spot.clone(),
        None => sqrt_price_to_price(book.root.clone(), decimals.0, decimals.1).map_err(broken)?,
    };
    Ok(Grid {
        kind: "ticks",
        spot,
        bins,
        active: usize::try_from(at - first).map_err(broken)?,
    })
}

/// A Meteora DLMM pool's bins: each stored bin is one of the grid, priced by the program's own power, token X being the
/// pool's token0. A bin that is not listed holds nothing. Only that variant stores a bin distribution.
fn bin_grid(row: &Row, decimals: (u8, u8), each_side: i32) -> Result<Grid, ReadError> {
    if row.protocol != "meteora" || row.variant != "dlmm" {
        return Err(unserved());
    }
    let (Some(step), Some(active)) = (row.bin_step, row.active_bin_id) else {
        return Err(none("The pool state is not stored yet"));
    };
    let points: Vec<BinPoint> = row.depth.points("bins")?;
    let values = |point: &BinPoint| point.x.len() + point.y.len();
    let kept = is_kept(&points, |point| point.bin, values, 22, 38);
    let amounts = points
        .iter()
        .map(|point| {
            let amount = |text: &str| {
                let value: u128 = text.parse().ok()?;
                (text.len() <= 20 && value.to_string() == *text).then(|| Int::from(value))
            };
            ((-MAX_BIN..=MAX_BIN).contains(&point.bin))
                .then_some((point.bin, (amount(&point.x)?, amount(&point.y)?)))
        })
        .collect::<Option<HashMap<_, _>>>()
        .filter(|_| kept)
        .ok_or_else(unreadable)?;
    let price = |id: i32| {
        let raw = bin_price(id, step)
            .map_err(broken)?
            .ok_or(())
            .map_err(outside)?;
        bin_price_to_price(raw, decimals.0, decimals.1).map_err(broken)
    };
    let bins = (active.saturating_sub(each_side)..=active.saturating_add(each_side))
        .map(|id| {
            let (amount0, amount1) = amounts.get(&id).cloned().unwrap_or_default();
            Ok(Bin {
                low: price(id)?,
                high: price(id.saturating_add(1))?,
                amount0,
                amount1,
            })
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    Ok(Grid {
        kind: "bins",
        spot: price(active)?,
        bins,
        active: usize::try_from(each_side).map_err(broken)?,
    })
}

fn unserved() -> ReadError {
    none("This pool has no tick grid or reserves; its depth is not served yet")
}

/// Every price is one base token in the quote token. A bin's value is both sides at the quote token's US dollar price
/// and the pool's price now, `unavailable` without that price.
fn answer(row: &Row, market: &Market, now: i64) -> Result<Value, ReadError> {
    if !matches!(row.family.as_str(), "tick" | "reserve" | "bin") {
        return Err(unserved());
    }
    row.depth.check(row.tick, row.liquidity.as_deref())?;
    let (Some(decimals0), Some(decimals1), Some(base_is_token0)) =
        (row.decimals0, row.decimals1, row.base_is_token0)
    else {
        return Err(none(
            "The pool state or its token decimals are not stored yet",
        ));
    };
    let decimals = (decimals0, decimals1);
    let (width, each_side) = (market.depth_bin_ticks, market.depth_bins_each_side);
    let places = market.depth_places;
    let grid = match row.family.as_str() {
        "bin" => bin_grid(row, decimals, each_side)?,
        "reserve" => tick_grid(&reserve_book(row, decimals)?, decimals, width, each_side)?,
        _ => tick_grid(&tick_book(row)?, decimals, width, each_side)?,
    };
    let oriented = |price: &Ratio| {
        if base_is_token0 {
            Ok(price.clone())
        } else {
            ratio::inverse(price)
        }
    };
    let spot = oriented(&grid.spot)?;
    let observed_at = nonnegative_integer(row.state_at.unwrap_or(now))?;
    let quote = row
        .quote
        .figure(Freshness::new(now, market.stale_after_seconds)?)?
        .map(|price| ratio::read(&price))?;
    let (base_decimals, quote_decimals) = if base_is_token0 {
        (decimals0, decimals1)
    } else {
        (decimals1, decimals0)
    };
    let mut bins = grid
        .bins
        .iter()
        .map(|bin| {
            let (low, high) = if base_is_token0 {
                (bin.low.clone(), bin.high.clone())
            } else {
                (ratio::inverse(&bin.high)?, ratio::inverse(&bin.low)?)
            };
            let (base, held) = if base_is_token0 {
                (&bin.amount0, &bin.amount1)
            } else {
                (&bin.amount1, &bin.amount0)
            };
            let base_worth = ratio::multiply(&ratio::tokens(base, base_decimals)?, &spot);
            let both = ratio::add(&base_worth, &ratio::tokens(held, quote_decimals)?);
            Ok(json!({
                "low": ratio::write(&low, places)?,
                "high": ratio::write(&high, places)?,
                "base": base.to_string(),
                "quote": held.to_string(),
                "valueUsd": ratio::worth(&both, observed_at, &quote, places)?,
            }))
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    // Bins run from the lowest pool price up; a pool priced the other way round has them in reverse tick order.
    let mut active = grid.active;
    if !base_is_token0 {
        bins.reverse();
        active = bins.len() - 1 - active;
    }
    Ok(json!({
        "grid": grid.kind,
        "price": ratio::write(&spot, places)?,
        "bins": bins,
        "active": active,
        "asOf": observed_at,
    }))
}

async fn read(state: &super::State, pool_id: i64) -> Result<Value, ReadError> {
    let params = vec![Param::Integer(pool_id)];
    let [rows] = state.store.read([Statement::new(READ, params)]).await?;
    let row = parse::<Row>(&rows)?
        .pop()
        .ok_or_else(|| Problem::not_found("No such pool"))?;
    answer(&row, &state.settings.now().market, unix_seconds()?)
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    let (path, input) = match PoolPath::parse(path) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    path.market(&state, &headers, POLICY, &json!({"path":input}), |id| {
        read(&state, id)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The naive oracle: each tick on its own, with the liquidity of every point at or below it.
    fn tick_by_tick(book: &Book, lower: i32, upper: i32) -> (Int, Int) {
        let mut sums = (Int::ZERO, Int::ZERO);
        for tick in lower..upper {
            let force: Int = book
                .nets
                .iter()
                .filter(|(at, _)| *at <= tick)
                .map(|(_, net)| net)
                .sum();
            let force = u128::try_from(&force).unwrap();
            let low = tick_to_sqrt_price(tick).unwrap();
            let high = tick_to_sqrt_price(tick + 1).unwrap();
            let split = book.root.clone().clamp(low.clone(), high.clone());
            sums.1 += amount1_delta(&low, &split, force, false).unwrap();
            sums.0 += amount0_delta(&split, &high, force, false).unwrap();
        }
        sums
    }

    #[test]
    fn a_bin_holds_what_its_ticks_hold_one_by_one() {
        let nets = [
            (-250, 5),
            (-130, 7),
            (-100, -4),
            (30, 9),
            (60, -8),
            (200, -9),
        ];
        let unit = Int::from(10).pow(18);
        for tick in [-240, -100, 35, 99, 100, 180] {
            let book = Book {
                root: tick_to_sqrt_price(tick).unwrap() + 1_000_u32,
                tick,
                nets: nets.map(|(at, net)| (at, &unit * net)).to_vec(),
                spot: None,
            };
            let grid = tick_grid(&book, (18, 18), 100, 70).unwrap();
            assert_eq!(grid.bins.len(), 141);
            let first = tick.div_euclid(100) - 70;
            for bin in -4..4 {
                let shown = &grid.bins[usize::try_from(bin - first).unwrap()];
                let (amount0, amount1) = tick_by_tick(&book, bin * 100, (bin + 1) * 100);
                // Each side rounds down once per piece, the oracle once per tick.
                for (shown, oracle) in [(&shown.amount0, amount0), (&shown.amount1, amount1)] {
                    let short = shown - &oracle;
                    assert!(
                        short >= Int::ZERO && short <= Int::from(100),
                        "{tick} {bin}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_distribution_out_of_order_or_too_large_is_not_kept() {
        let point = |tick, net: &str| TickPoint {
            tick,
            net: net.to_owned(),
        };
        let kept = |points: &[TickPoint]| is_kept(points, |p| p.tick, |p| p.net.len(), 18, 46);
        assert!(kept(&[]) && kept(&[point(1, "5"), point(2, "-5")]));
        assert!(!kept(&[point(2, "5"), point(1, "-5")]));
        assert!(!kept(&[point(1, "5"), point(1, "-5")]));
        let many: Vec<_> = (0..4_000)
            .map(|tick| point(tick, &"9".repeat(38)))
            .collect();
        assert!(!kept(&many) && kept(&many[..1_000]));
    }
}
