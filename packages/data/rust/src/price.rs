//! USD prices of every token of one chain, from its pools and its trusted stable anchors.
//!
//! Two layers. A token's direct price is the median of its pools with an anchor. Its price is the median of those
//! pools and of its pools with a token that has a direct price. No route is longer than two hops, and the direct price
//! of an intermediate reads anchor pools only, so a token never prices itself.
//!
//! P pools cost O(P log P) comparisons. A route goes through the intermediate's median, not through each of its pools,
//! so a stranger who opens many pools adds one route each and never a product of routes.
use invictus_protocols::{Int, Ratio, Result};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};

/// Base units with their decimals.
#[derive(Clone, Debug)]
pub struct Amount {
    pub units: Int,
    pub decimals: u8,
}

/// A pool's state. Equivalent tokens (WETH and ETH) carry one id, which the caller decides.
#[derive(Clone, Debug)]
pub struct Pool {
    pub id: i64,
    pub tokens: [i64; 2],
    /// Whole token1 for one whole token0. Positive.
    pub price: Ratio,
    pub reserves: [Amount; 2],
    /// Unix seconds at which this state was known to hold.
    pub observed_at: i64,
}

/// Thresholds, from settings through the caller.
#[derive(Clone, Debug)]
pub struct Rules {
    /// A route whose thinnest side is worth less than this many whole dollars is dropped.
    pub min_weight_usd: u64,
    /// A route further than this from the first median is dropped, in basis points.
    pub outlier_bps: u32,
    /// The largest tolerated distance of an anchor from 1 USD, in basis points.
    pub peg_bps: u32,
    /// The heaviest routes kept for one token.
    pub max_routes: usize,
    /// An older price is stale.
    pub max_age_s: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Price {
    Exact {
        usd: Ratio,
        observed_at: i64,
    },
    Stale {
        usd: Ratio,
        observed_at: i64,
    },
    Disputed {
        usd: Ratio,
        reason: &'static str,
        observed_at: i64,
    },
    Unavailable(&'static str),
}

pub const NO_ROUTE: &str = "no liquid route of two hops or fewer to an observed USD anchor";
pub const ONE_ROUTE: &str = "only one independent liquid route";
pub const OFF_PEG: &str = "an observed stable anchor is off its peg";

pub struct Anchor {
    pub usd: Ratio,
    pub stable: bool,
}

/// What a token is worth and what stands behind it.
#[derive(Clone)]
struct Quote {
    usd: Ratio,
    /// Micro-dollars behind the price, rounded down.
    weight: Int,
    off_peg: bool,
    bottleneck: Option<i64>,
    observed_at: i64,
}

struct Route {
    pool: i64,
    quote: Quote,
}

fn whole(n: u64) -> Ratio {
    Ratio {
        numerator: n.into(),
        denominator: 1.into(),
    }
}

fn times(a: &Ratio, b: &Ratio) -> Result<Ratio> {
    Ratio::scaled(
        &a.numerator * &b.numerator,
        &a.denominator * &b.denominator,
        0,
        0,
    )
}

fn compare(a: &Ratio, b: &Ratio) -> Ordering {
    (&a.numerator * &b.denominator).cmp(&(&b.numerator * &a.denominator))
}

/// Whether `a` is within `bps` basis points of `b`.
pub fn near(a: &Ratio, b: &Ratio, bps: u32) -> bool {
    let (x, y) = (&a.numerator * &b.denominator, &b.numerator * &a.denominator);
    let gap = if x > y { &x - &y } else { &y - &x };
    gap * 10_000 <= y * bps
}

/// Decimal text with at most `places` decimals, rounded away from zero so a positive price is never stored as zero.
pub fn decimal(value: &Ratio, places: u8) -> String {
    let scaled: Int = &value.numerator * Int::from(10).pow(places.into());
    let units: Int = (scaled + &value.denominator - 1) / &value.denominator;
    let digits = format!("{units:0>width$}", width = usize::from(places) + 1);
    let (whole, part) = digits.split_at(digits.len() - usize::from(places));
    match part.trim_end_matches('0') {
        "" => whole.into(),
        part => format!("{whole}.{part}"),
    }
}

/// Micro-dollars of an amount, rounded down: a weight orders and bounds routes and is never shown.
fn micro_usd(amount: &Amount, usd: &Ratio) -> Int {
    &amount.units * &usd.numerator * 1_000_000
        / (Int::from(10).pow(amount.decimals.into()) * &usd.denominator)
}

/// The first route, by value then pool, whose cumulative weight reaches half of the total. Sorts `routes`.
fn weighted_median(routes: &mut [Route]) -> Option<&Route> {
    routes.sort_by(|a, b| compare(&a.quote.usd, &b.quote.usd).then(a.pool.cmp(&b.pool)));
    let total: Int = routes.iter().map(|r| &r.quote.weight).sum();
    let mut sum = Int::ZERO;
    routes.iter().find(|r| {
        sum += &r.quote.weight;
        &sum * 2 >= total
    })
}

fn settle(mut routes: Vec<Route>, rules: &Rules) -> Option<Quote> {
    let least = Int::from(rules.min_weight_usd) * 1_000_000;
    routes.retain(|r| r.quote.weight >= least && r.quote.weight > Int::ZERO);
    routes.sort_by(|a, b| {
        b.quote
            .weight
            .cmp(&a.quote.weight)
            .then(a.pool.cmp(&b.pool))
    });
    routes.truncate(rules.max_routes);
    let first = weighted_median(&mut routes)?.quote.usd.clone();
    routes.retain(|r| near(&r.quote.usd, &first, rules.outlier_bps));
    let usd = weighted_median(&mut routes)?.quote.usd.clone();
    // Distinct first pools still rely on one price when every route ends at the same lone pool.
    let bottleneck = match routes.as_slice() {
        [one] => Some(one.pool),
        [first, rest @ ..] => first
            .quote
            .bottleneck
            .filter(|id| rest.iter().all(|r| r.quote.bottleneck == Some(*id))),
        [] => return None,
    };
    Some(Quote {
        bottleneck,
        usd,
        weight: routes.iter().map(|r| &r.quote.weight).sum(),
        off_peg: routes.iter().any(|r| r.quote.off_peg),
        observed_at: routes.iter().map(|r| r.quote.observed_at).min()?,
    })
}

/// The route from side `side` of a pool through its other token, worth `other`.
fn route(pool: &Pool, side: usize, other: &Quote) -> Result<Route> {
    let per = if side == 0 {
        pool.price.clone()
    } else {
        Ratio::scaled(
            pool.price.denominator.clone(),
            pool.price.numerator.clone(),
            0,
            0,
        )?
    };
    let usd = times(&per, &other.usd)?;
    let held =
        micro_usd(&pool.reserves[1 - side], &other.usd).min(micro_usd(&pool.reserves[side], &usd));
    Ok(Route {
        pool: pool.id,
        quote: Quote {
            usd,
            bottleneck: other.bottleneck,
            weight: held.min(other.weight.clone()),
            off_peg: other.off_peg,
            observed_at: pool.observed_at.min(other.observed_at),
        },
    })
}

/// Every token's quote with the anchors worth `anchors`. An anchor is a given: it gets no quote here.
fn solve(
    pools: &[Pool],
    anchors: &HashMap<i64, Quote>,
    rules: &Rules,
) -> Result<HashMap<i64, Quote>> {
    let mut direct: HashMap<i64, Vec<Route>> = HashMap::new();
    for pool in pools {
        for side in [0, 1] {
            let token = pool.tokens[side];
            if anchors.contains_key(&token) {
                continue;
            }
            if let Some(anchor) = anchors.get(&pool.tokens[1 - side]) {
                direct
                    .entry(token)
                    .or_default()
                    .push(route(pool, side, anchor)?);
            }
        }
    }
    let mut all: HashMap<i64, Vec<Route>> = HashMap::new();
    let mut middles = HashMap::new();
    for (token, routes) in direct {
        let copy = routes
            .iter()
            .map(|r| Route {
                pool: r.pool,
                quote: r.quote.clone(),
            })
            .collect();
        if let Some(quote) = settle(copy, rules) {
            middles.insert(token, quote);
        }
        all.insert(token, routes);
    }
    for pool in pools {
        for side in [0, 1] {
            let (token, other) = (pool.tokens[side], pool.tokens[1 - side]);
            if token == other || anchors.contains_key(&token) {
                continue;
            }
            if let Some(middle) = middles.get(&other) {
                all.entry(token)
                    .or_default()
                    .push(route(pool, side, middle)?);
            }
        }
    }
    Ok(all
        .into_iter()
        .filter_map(|(token, routes)| Some((token, settle(routes, rules)?)))
        .collect())
}

/// All anchor values must be fresh observations from outside this graph.
/// Even a stable inside the peg tolerance contributes its observed value.
pub fn prices(
    pools: &[Pool],
    anchors: &HashMap<i64, Anchor>,
    rules: &Rules,
    now: i64,
) -> Result<BTreeMap<i64, Price>> {
    let bound: Int = Int::from(1) << 256usize;
    let quotes = anchors
        .iter()
        .map(|(&token, a)| {
            (
                token,
                Quote {
                    usd: a.usd.clone(),
                    weight: bound.clone(),
                    bottleneck: None,
                    off_peg: a.stable && !near(&a.usd, &whole(1), rules.peg_bps),
                    observed_at: i64::MAX,
                },
            )
        })
        .collect();
    let solved = solve(pools, &quotes, rules)?;
    let mut out = BTreeMap::new();
    for token in pools.iter().flat_map(|p| p.tokens) {
        if anchors.contains_key(&token) || out.contains_key(&token) {
            continue;
        }
        let price = match solved.get(&token) {
            None => Price::Unavailable(NO_ROUTE),
            Some(q) if now.saturating_sub(q.observed_at) > rules.max_age_s => Price::Stale {
                usd: q.usd.clone(),
                observed_at: q.observed_at,
            },
            Some(q) if q.off_peg || q.bottleneck.is_some() => Price::Disputed {
                usd: q.usd.clone(),
                reason: if q.off_peg { OFF_PEG } else { ONE_ROUTE },
                observed_at: q.observed_at,
            },
            Some(q) => Price::Exact {
                usd: q.usd.clone(),
                observed_at: q.observed_at,
            },
        };
        out.insert(token, price);
    }
    Ok(out)
}
