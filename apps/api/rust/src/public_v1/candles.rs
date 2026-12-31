//! `GET /v1/pools/{pool}/candles`: stored buckets, 4h folded from 1h, seconds folded from swaps (tick pools only). A
//! bucket without trades or data is a gap, never an invented price.
use std::collections::{BTreeMap, HashMap};

use axum::{
    extract::{Path, RawQuery, State, rejection::PathRejection},
    http::HeaderMap,
    response::Response,
};
use invictus_protocols::{Int, Ratio, tick::sqrt_price_to_price};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    http::{Policy, Problem},
    input::{Input, SAFE_INTEGER},
    measurement::{Measured, nonnegative_integer, unavailable},
    path::{self, StoredPool},
    ratio,
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "listPoolCandles",
    max_age: 10,
    stale: 60,
};
/// Each interval of the contract with its length in seconds.
pub(super) const INTERVALS: [(&str, i64); 11] = [
    ("1s", 1),
    ("5s", 5),
    ("15s", 15),
    ("30s", 30),
    ("1m", 60),
    ("5m", 300),
    ("15m", 900),
    ("30m", 1_800),
    ("1h", 3_600),
    ("4h", 14_400),
    ("1d", 86_400),
];
pub(super) const DAY: i64 = 86_400;
const HOUR: i64 = 3_600;

const COLUMNS: &str = "
extract(epoch FROM bucket)::bigint AS bucket, basis, coverage, open::text, high::text, low::text, close::text,
volume_usd::text, token0_open_usd::text, token0_high_usd::text, token0_low_usd::text, token0_close_usd::text,
token1_open_usd::text, token1_high_usd::text, token1_low_usd::text, token1_close_usd::text, usd_coverage";
const RANGES: &str = "
SELECT extract(epoch FROM starts_at)::bigint AS starts, extract(epoch FROM ends_at)::bigint AS ends
FROM market.candle_coverage
WHERE pool_id = $1::bigint AND resolution = $2::text AND ends_at > to_timestamp($3::bigint)
  AND starts_at < to_timestamp($4::bigint)
ORDER BY starts_at";
const POOL: &str = "
SELECT pc.base_token_id = p.token0_id AS base_is_token0, bt.symbol AS base, qt.symbol AS quote,
       p.family, t0.decimals AS decimals0, t1.decimals AS decimals1,
       (SELECT extract(epoch FROM min(starts_at))::bigint FROM market.candle_coverage
        WHERE pool_id = p.pool_id AND resolution = $2::text) AS earliest
FROM market.pools p
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens bt ON bt.token_id = pc.base_token_id
JOIN asset.tokens qt ON qt.token_id = pc.quote_token_id
WHERE p.pool_id = $1::bigint";
/// Newest first and bounded: a cut page drops its oldest second, which may be partial.
const SWAPS: &str = "
SELECT floor(extract(epoch FROM block_time))::bigint AS time, sqrt_price::text AS sqrt_price
FROM market.swaps
WHERE pool_id = $1::bigint AND block_time >= to_timestamp($2::bigint) AND block_time < to_timestamp($3::bigint)
  AND sqrt_price IS NOT NULL
ORDER BY block_time DESC, block_number DESC, tx_index DESC, event_index DESC
LIMIT $4::bigint";

/// The interval whose stored rows and coverage a page of `interval` is read from. Seconds are built from swaps, and the
/// minute coverage says which time the indexer saw.
pub(super) fn source(interval: &'static str, length: i64) -> &'static str {
    match interval {
        "4h" => "1h",
        _ if length < 60 => "1m",
        stored => stored,
    }
}

#[derive(Deserialize)]
struct Side {
    base_is_token0: bool,
    base: Option<String>,
    quote: Option<String>,
    family: String,
    decimals0: Option<u8>,
    decimals1: Option<u8>,
    earliest: Option<i64>,
}

#[derive(Deserialize)]
struct Swap {
    time: i64,
    sqrt_price: String,
}

#[derive(Deserialize)]
struct Row {
    bucket: i64,
    basis: String,
    coverage: String,
    open: String,
    high: String,
    low: String,
    close: String,
    volume_usd: Option<String>,
    token0_open_usd: Option<String>,
    token0_high_usd: Option<String>,
    token0_low_usd: Option<String>,
    token0_close_usd: Option<String>,
    token1_open_usd: Option<String>,
    token1_high_usd: Option<String>,
    token1_low_usd: Option<String>,
    token1_close_usd: Option<String>,
    usd_coverage: Usd,
}

/// How many of a bucket's swaps have a USD value.
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Usd {
    Complete,
    Partial,
    None,
}

/// Buckets a writer covers, sorted by start: `from` inclusive, `to` exclusive, Unix seconds.
#[derive(Deserialize)]
struct Range {
    starts: i64,
    ends: i64,
}

#[derive(Clone)]
struct Prices {
    open: Ratio,
    high: Ratio,
    low: Ratio,
    close: Ratio,
}

impl Prices {
    fn read(open: &str, high: &str, low: &str, close: &str) -> Result<Self, ReadError> {
        Ok(Self {
            open: ratio::read(open)?,
            high: ratio::read(high)?,
            low: ratio::read(low)?,
            close: ratio::read(close)?,
        })
    }

    /// The same of four optional texts; one that is missing makes no candle.
    fn some(parts: [&Option<String>; 4]) -> Result<Option<Self>, ReadError> {
        match parts.map(Option::as_deref) {
            [Some(open), Some(high), Some(low), Some(close)] => {
                Self::read(open, high, low, close).map(Some)
            }
            _ => Ok(None),
        }
    }

    fn absorb(&mut self, later: &Self) {
        if ratio::less(&self.high, &later.high) {
            self.high = later.high.clone();
        }
        if ratio::less(&later.low, &self.low) {
            self.low = later.low.clone();
        }
        self.close = later.close.clone();
    }

    /// The prices of the other token: each inverted, the highest from the lowest. `None` when one is zero.
    fn inverted(&self) -> Option<Self> {
        Some(Self {
            open: ratio::inverse(&self.open).ok()?,
            high: ratio::inverse(&self.low).ok()?,
            low: ratio::inverse(&self.high).ok()?,
            close: ratio::inverse(&self.close).ok()?,
        })
    }

    fn wire(&self, places: usize) -> Result<[String; 4], ReadError> {
        Ok([
            ratio::write(&self.open, places)?,
            ratio::write(&self.high, places)?,
            ratio::write(&self.low, places)?,
            ratio::write(&self.close, places)?,
        ])
    }
}

struct Bucket {
    from_swaps: bool,
    complete: bool,
    /// Whole token1 per whole token0.
    quote: Prices,
    /// Token0 and token1 in US dollars.
    usd: Option<[Prices; 2]>,
    usd_coverage: Usd,
    volume_usd: Option<Ratio>,
}

impl Bucket {
    fn stored(row: &Row) -> Result<Self, ReadError> {
        let token0 = Prices::some([
            &row.token0_open_usd,
            &row.token0_high_usd,
            &row.token0_low_usd,
            &row.token0_close_usd,
        ])?;
        let token1 = Prices::some([
            &row.token1_open_usd,
            &row.token1_high_usd,
            &row.token1_low_usd,
            &row.token1_close_usd,
        ])?;
        Ok(Self {
            from_swaps: row.basis == "swap",
            complete: row.coverage == "complete",
            quote: Prices::read(&row.open, &row.high, &row.low, &row.close)?,
            usd: token0.zip(token1).map(|(token0, token1)| [token0, token1]),
            usd_coverage: row.usd_coverage,
            volume_usd: row.volume_usd.as_deref().map(ratio::read).transpose()?,
        })
    }

    /// Joins the next bucket in time: a volume one of them lacks is not known for both.
    fn absorb(&mut self, later: Self) {
        self.from_swaps &= later.from_swaps;
        self.complete &= later.complete;
        self.quote.absorb(&later.quote);
        match (&mut self.usd, later.usd) {
            (Some(held), Some(later)) => {
                for (side, later) in held.iter_mut().zip(&later) {
                    side.absorb(later);
                }
            }
            (held @ None, later) => *held = later,
            (Some(_), None) => {}
        }
        if self.usd_coverage != later.usd_coverage {
            self.usd_coverage = Usd::Partial;
        }
        self.volume_usd = self
            .volume_usd
            .take()
            .zip(later.volume_usd)
            .map(|(held, later)| ratio::add(&held, &later));
    }
}

/// Joins ranges that overlap or touch, so one range answers whether a span is covered.
fn joined(ranges: Vec<Range>) -> Vec<Range> {
    let mut out: Vec<Range> = Vec::with_capacity(ranges.len());
    for range in ranges {
        match out.last_mut() {
            Some(last) if range.starts <= last.ends => last.ends = last.ends.max(range.ends),
            _ => out.push(range),
        }
    }
    out
}

/// Whether the joined ranges cover all of `[from, to)`. O(log n).
fn covered(ranges: &[Range], from: i64, to: i64) -> bool {
    let after = ranges.partition_point(|range| range.starts <= from);
    after.checked_sub(1).is_some_and(|at| ranges[at].ends >= to)
}

/// The stored buckets, folded to four hours when that is what is asked. A folded bucket is complete only when every
/// hour is: stored complete, or without a row inside covered time (the writer saw no trade there). O(rows log rows).
fn stored(rows: &[Row], fold: bool, ranges: &[Range]) -> Result<BTreeMap<i64, Bucket>, ReadError> {
    let hours: BTreeMap<i64, Bucket> = rows
        .iter()
        .map(|row| Ok((row.bucket, Bucket::stored(row)?)))
        .collect::<Result<_, ReadError>>()?;
    if !fold {
        return Ok(hours);
    }
    let length = 4 * HOUR;
    let mut out: BTreeMap<i64, Bucket> = BTreeMap::new();
    let mut held = Vec::with_capacity(hours.len());
    for (time, bucket) in hours {
        held.push(time);
        let start = time - time % length;
        if let Some(open) = out.get_mut(&start) {
            open.absorb(bucket);
        } else {
            out.insert(start, bucket);
        }
    }
    for (start, bucket) in &mut out {
        bucket.complete &= (0..4)
            .map(|hour| start + hour * HOUR)
            .all(|at| held.binary_search(&at).is_ok() || covered(ranges, at, at + HOUR));
    }
    Ok(out)
}

/// The buckets of swaps, given newest first. The square root orders prices as the price does, so only a bucket's four
/// are turned into one. A bucket is complete only when the coverage reaches its end: swaps arrive in batches, so a
/// second it has not passed may still lack some. O(swaps).
fn folded(
    swaps: &[Swap],
    length: i64,
    decimals: (u8, u8),
    ranges: &[Range],
) -> Result<BTreeMap<i64, Bucket>, ReadError> {
    let mut roots: BTreeMap<i64, [Int; 4]> = BTreeMap::new();
    for swap in swaps.iter().rev() {
        let root = ratio::integer(&swap.sqrt_price)?;
        roots
            .entry(swap.time - swap.time % length)
            .and_modify(|[_, high, low, close]| {
                if root > *high {
                    high.clone_from(&root);
                }
                if root < *low {
                    low.clone_from(&root);
                }
                close.clone_from(&root);
            })
            .or_insert_with(|| std::array::from_fn(|_| root.clone()));
    }
    let price = |root: Int| {
        sqrt_price_to_price(root, decimals.0, decimals.1).map_err(|_| ReadError::InvalidOutput)
    };
    roots
        .into_iter()
        .map(|(time, [open, high, low, close])| {
            let bucket = Bucket {
                from_swaps: true,
                complete: covered(ranges, time, time + length),
                quote: Prices {
                    open: price(open)?,
                    high: price(high)?,
                    low: price(low)?,
                    close: price(close)?,
                },
                usd: None,
                usd_coverage: Usd::None,
                volume_usd: None,
            };
            Ok((time, bucket))
        })
        .collect()
}

struct Query {
    interval: &'static str,
    length: i64,
    before: Option<i64>,
    limit: i64,
    usd: bool,
}

fn parse_query(raw: Option<&str>) -> Result<(Query, Value), Problem> {
    let mut input = Input::query(raw)?;
    let interval = input.required_choice("interval", &INTERVALS.map(|(name, _)| name));
    let before = input.whole("before", 0, SAFE_INTEGER);
    let limit = input.integer("limit", 1, 1_000, 500);
    let unit = input.choice("unit", &["quote", "usd"], Some("quote"));
    let parsed = input.finish()?;
    let (interval, length) = interval
        .and_then(|name| INTERVALS.into_iter().find(|(known, _)| *known == name))
        .ok_or_else(|| Problem::invalid(Vec::new()))?;
    let query = Query {
        interval,
        length,
        before,
        limit,
        usd: unit == Some("usd"),
    };
    Ok((query, parsed))
}

/// `time` or the next multiple of `length` after it.
const fn align_up(time: i64, length: i64) -> i64 {
    (time + length - 1).div_euclid(length) * length
}

/// One bucket with a candle. In US dollars, one whose base token has no USD price is `missing` with `no-usd-price`,
/// never a price made up from the quote token.
fn traded(
    bucket: &Bucket,
    time: i64,
    query: &Query,
    base_is_token0: bool,
    &Window { now, places, .. }: &Window,
) -> Result<Value, ReadError> {
    let gap =
        |reason| json!({"time": time, "kind": "missing", "coverage": "missing", "reason": reason});
    let prices = if query.usd {
        let Some([token0, token1]) = &bucket.usd else {
            return Ok(gap("no-usd-price"));
        };
        Some(if base_is_token0 { token0 } else { token1 }.clone())
    } else if base_is_token0 {
        Some(bucket.quote.clone())
    } else {
        bucket.quote.inverted()
    };
    let Some(prices) = prices else {
        return Ok(gap("no-data"));
    };
    let ends = time + query.length;
    // A bucket still open can take more trades, so it is not complete.
    let complete =
        bucket.complete && ends <= now && (!query.usd || bucket.usd_coverage == Usd::Complete);
    let volume = match &bucket.volume_usd {
        Some(volume) => Measured::Exact {
            value: ratio::write(volume, places)?,
            observed_at: nonnegative_integer(ends.min(now))?,
        },
        None => unavailable("no USD value stored for this bucket")?,
    };
    let [open, high, low, close] = prices.wire(places)?;
    Ok(json!({
        "time": time,
        "kind": "traded",
        "coverage": if complete { "complete" } else { "partial" },
        "basis": if bucket.from_swaps { "swap" } else { "provider" },
        "open": open,
        "high": high,
        "low": low,
        "close": close,
        "volumeUsd": volume,
    }))
}

struct Window {
    from: i64,
    to: i64,
    /// The start of the pool's earliest covered time, or `None` when nothing is covered.
    earliest: Option<i64>,
    now: i64,
    /// Decimal places a price is written with.
    places: usize,
}

/// One page, oldest first: every bucket of the window is an item. One with a candle is `traded`, one inside covered
/// time is `no_trades`, any other is `missing`.
fn page(
    query: &Query,
    side: &Side,
    window: &Window,
    buckets: &BTreeMap<i64, Bucket>,
    ranges: &[Range],
) -> Result<Value, ReadError> {
    let Query { length, .. } = *query;
    let Window {
        from,
        to,
        earliest,
        now,
        ..
    } = *window;
    let start = earliest.map_or(to, |at| from.max(at - at % length));
    let mut items = Vec::new();
    let mut time = start;
    while time < to {
        items.push(match buckets.get(&time) {
            Some(bucket) => traded(bucket, time, query, side.base_is_token0, window)?,
            None if covered(ranges, time, time + length) => {
                json!({"time": time, "kind": "no_trades", "coverage": "complete"})
            }
            None => {
                json!({"time": time, "kind": "missing", "coverage": "missing", "reason": "no-data"})
            }
        });
        time += length;
    }
    let shown = || {
        buckets
            .iter()
            .filter(|&(&time, _)| time >= start && time < to)
            .map(|(_, bucket)| bucket)
    };
    let usd_coverage = if !query.usd {
        None
    } else if shown().all(|bucket| bucket.usd.is_none()) {
        Some("none")
    } else if shown().all(|bucket| bucket.usd_coverage == Usd::Complete) {
        Some("complete")
    } else {
        Some("partial")
    };
    let quote = if query.usd {
        Some("USD")
    } else {
        side.quote.as_deref()
    };
    Ok(json!({
        "interval": query.interval,
        "subject": {"base": side.base, "quote": quote},
        "unit": if query.usd { "usd" } else { "quote" },
        "usdCoverage": usd_coverage,
        "items": items,
        "older": earliest.filter(|&earliest| start > earliest).map(|_| start),
        "asOf": now,
    }))
}

#[cfg(feature = "public-runtime")]
pub(super) async fn current(
    state: &super::State,
    id: i64,
    interval: &'static str,
    length: i64,
    [pool, swaps]: [Statement; 2],
) -> Result<([Vec<String>; 2], Value), ReadError> {
    let query = Query {
        interval,
        length,
        before: None,
        limit: 1,
        usd: false,
    };
    let settings = state.settings.now();
    let (window, [side, rows, ranges]) = plan(id, &query, &settings.market)?;
    // Prices, trades and candles must be from the same repeatable-read snapshot.
    let [pool, swaps, side, rows, ranges] =
        state.store.read([pool, swaps, side, rows, ranges]).await?;
    let time = window.from;
    let page = render(query, window, &settings.market, [side, rows, ranges])?;
    let candle = page["items"]
        .as_array()
        .and_then(|a| a.last())
        .cloned()
        .unwrap_or_else(
            || json!({"time":time,"kind":"missing","coverage":"missing","reason":"no-data"}),
        );
    Ok(([pool, swaps], candle))
}
async fn read(state: super::State, pool: StoredPool, query: Query) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let market = &settings.market;
    let (window, statements) = plan(pool.pool_id, &query, market)?;
    render(query, window, market, state.store.read(statements).await?)
}
fn plan(
    pool_id: i64,
    query: &Query,
    market: &super::settings::Market,
) -> Result<(Window, [Statement; 3]), ReadError> {
    let length = query.length;
    let seconds = length < 60;
    let source = source(query.interval, length);
    let now = unix_seconds()?;
    // The window ends with the bucket before `before`, or with the current one; the future has no buckets.
    let current = now - now % length + length;
    let to = query
        .before
        .map_or(current, |before| align_up(before.min(current), length));
    let from = (to - query.limit * length).max(0);
    let id = Param::Integer(pool_id);
    let window = vec![
        id.clone(),
        source.into(),
        Param::Integer(from),
        Param::Integer(to),
    ];
    let rows = if seconds {
        let limit =
            i64::try_from(market.seconds_max_swaps + 1).map_err(|_| ReadError::InvalidOutput)?;
        let params = [from, to, limit].map(Param::Integer);
        Statement::new(SWAPS, [vec![id.clone()], params.to_vec()].concat())
    } else {
        let table = if length < HOUR {
            "candles_ltf"
        } else {
            "candles_htf"
        };
        let sql = format!(
            "SELECT {COLUMNS} FROM market.{table} WHERE pool_id = $1::bigint AND resolution = $2::text
               AND bucket >= to_timestamp($3::bigint) AND bucket < to_timestamp($4::bigint)"
        );
        Statement::new(sql, window.clone())
    };
    Ok((
        Window {
            from,
            to,
            earliest: None,
            now,
            places: market.candle_places,
        },
        [
            Statement::policed(POOL, vec![id, source.into()]),
            rows,
            Statement::policed(RANGES, window),
        ],
    ))
}
fn render(
    query: Query,
    mut window: Window,
    market: &super::settings::Market,
    [side, rows, ranges]: [Vec<String>; 3],
) -> Result<Value, ReadError> {
    let Window {
        mut from, to, now, ..
    } = window;
    let length = query.length;
    let seconds = length < 60;
    // The pool exists but its card or a token symbol is not stored yet: a later read may answer.
    let named = |text: &Option<String>| text.as_ref().is_some_and(|text| !text.is_empty());
    let side = parse::<Side>(&side)?
        .pop()
        .filter(|side| named(&side.base) && named(&side.quote))
        .ok_or_else(|| {
            Problem::unavailable(
                "Candles are not available yet: the pool has no card or a token has no symbol",
            )
        })?;
    let mut ranges = joined(parse(&ranges)?);
    let mut earliest = side.earliest;
    let buckets = if seconds {
        // Only a tick pool has swap prices; swaps past their retention are gone, so their time is not covered.
        let decimals = side
            .decimals0
            .zip(side.decimals1)
            .filter(|_| side.family == "tick");
        let mut swaps: Vec<Swap> = if decimals.is_some() {
            parse(&rows)?
        } else {
            Vec::new()
        };
        let mut dense = false;
        if swaps.len() > market.seconds_max_swaps {
            let oldest = swaps.last().map_or(to, |swap| swap.time);
            from = align_up(oldest + 1, length);
            swaps.retain(|swap| swap.time >= from);
            // One bucket holds more swaps than a page may read: its candle is not known, so it is `missing`, and the
            // cursor still moves past it.
            if from >= to {
                from = to - length;
                dense = true;
            }
        }
        let kept = align_up(now - market.swap_days * DAY, length);
        earliest = decimals.and(earliest).map(|earliest| earliest.max(kept));
        let buckets = folded(&swaps, length, decimals.unwrap_or_default(), &ranges)?;
        if dense {
            ranges.clear();
        }
        buckets
    } else {
        stored(&parse::<Row>(&rows)?, query.interval == "4h", &ranges)?
    };
    window.from = from;
    window.earliest = earliest;
    page(&query, &side, &window, &buckets, &ranges)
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

#[cfg(test)]
mod tests {
    use super::*;

    fn range(starts: i64, ends: i64) -> Range {
        Range { starts, ends }
    }

    #[test]
    fn a_span_is_covered_only_by_ranges_without_a_hole() {
        let ranges = joined(vec![
            range(0, 10),
            range(5, 7),
            range(10, 20),
            range(21, 30),
        ]);
        assert_eq!(ranges.len(), 2);
        for (from, to, whole) in [
            (0, 20, true),
            (7, 12, true),
            (19, 21, false),
            (20, 21, false),
            (21, 30, true),
            (21, 31, false),
            (-1, 5, false),
        ] {
            assert_eq!(covered(&ranges, from, to), whole, "{from}..{to}");
        }
        assert!(!covered(&[], 0, 1));
    }

    #[test]
    fn swaps_fold_in_their_order_and_an_uncovered_bucket_is_partial() {
        let root = |factor: u32| (Int::from(factor) << 96_usize).to_string();
        // Newest first, as the store gives them: 3, 1, 4, 2 in time order.
        let swaps = [(7, 2), (6, 4), (6, 1), (5, 3)].map(|(time, factor)| Swap {
            time,
            sqrt_price: root(factor),
        });
        let buckets = folded(&swaps, 5, (0, 0), &[range(0, 9)]).unwrap();
        let bucket = &buckets[&5];
        assert_eq!(
            bucket
                .quote
                .wire(18)
                .unwrap()
                .map(|text| text.split('.').next().unwrap().to_owned()),
            ["9", "16", "1", "4"]
        );
        assert!(!bucket.complete);
        assert!(folded(&swaps, 5, (0, 0), &[range(0, 10)]).unwrap()[&5].complete);
    }
}
