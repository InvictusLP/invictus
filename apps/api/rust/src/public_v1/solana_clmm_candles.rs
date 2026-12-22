//! Opt-in CLMM read component, deliberately not mounted in the public router.
//! Insertion and snapshot shape do not certify scan coverage.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sqlx::PgPool;

use super::{measurement, read_transaction, unix_seconds};

const MINUTE: i64 = 60;
const MAX_WINDOW: i64 = 60 * MINUTE;
const MAX_TRADES: u64 = 10_000;

#[derive(Clone, Copy)]
pub enum Unit {
    Quote,
    Usd,
}

#[derive(Clone, Copy)]
pub struct ClosedWindow {
    pub pool_id: i64,
    pub from: i64,
    pub to: i64,
    pub unit: Unit,
}

/// Empty in runtime until an independently verified, snapshot-bound source
/// can supply these pool-scoped, closed minute proofs. Never derive from swaps.
#[derive(Clone, Copy)]
pub struct WitnessedMinute {
    pub pool_id: i64,
    pub starts_at: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CandleError {
    InvalidWindow,
    Unavailable,
    UnwitnessedPool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandlePage {
    interval: &'static str,
    subject: Subject,
    unit: &'static str,
    usd_coverage: Option<&'static str>,
    items: Vec<Candle>,
    older: Option<i64>,
    as_of: i64,
}

#[derive(Serialize)]
struct Subject {
    base: String,
    quote: String,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum Candle {
    Missing {
        time: i64,
        coverage: &'static str,
        reason: &'static str,
    },
    NoTrades {
        time: i64,
        coverage: &'static str,
    },
    Traded {
        time: i64,
        coverage: &'static str,
        basis: &'static str,
        open: String,
        high: String,
        low: String,
        close: String,
        volume_usd: measurement::Measured<String>,
    },
}

#[derive(Deserialize)]
struct ReadWindow {
    base: String,
    quote: String,
    count: u64,
    buckets: Vec<ObservedBucket>,
}

#[derive(Deserialize)]
struct ObservedBucket {
    bucket: i64,
    valid: bool,
    open: Option<String>,
    high: Option<String>,
    low: Option<String>,
    close: Option<String>,
}

fn missing(time: i64, reason: &'static str) -> Candle {
    Candle::Missing {
        time,
        coverage: "missing",
        reason,
    }
}

fn quote_candle(time: i64, row: ObservedBucket, complete: bool) -> Candle {
    let (Some(open), Some(high), Some(low), Some(close)) = (row.open, row.high, row.low, row.close)
    else {
        return missing(time, "no-data");
    };
    if [&open, &high, &low, &close]
        .iter()
        .any(|p| measurement::decimal(p).is_err())
    {
        return missing(time, "no-data");
    }
    Candle::Traded {
        time,
        coverage: if complete { "complete" } else { "partial" },
        basis: "swap",
        open,
        high,
        low,
        close,
        volume_usd: measurement::Measured::Unavailable {
            reason: "no historical USD valuation for these swaps".into(),
        },
    }
}

fn valid(window: ClosedWindow, as_of: i64) -> bool {
    window.pool_id > 0
        && window.from >= 0
        && window.to <= as_of
        && window.from % MINUTE == 0
        && window.to % MINUTE == 0
        && window
            .to
            .checked_sub(window.from)
            .is_some_and(|span| (MINUTE..=MAX_WINDOW).contains(&span))
}

fn project(
    window: ClosedWindow,
    observed: ReadWindow,
    witnesses: &[WitnessedMinute],
    as_of: i64,
) -> Result<CandlePage, CandleError> {
    if observed.count > MAX_TRADES
        || measurement::bounded_text(&observed.base, 64).is_err()
        || measurement::bounded_text(&observed.quote, 64).is_err()
    {
        return Err(CandleError::Unavailable);
    }
    let usd = matches!(window.unit, Unit::Usd);
    let mut observed_rows = BTreeMap::new();
    for row in observed.buckets {
        if !(window.from..window.to).contains(&row.bucket)
            || row.bucket % MINUTE != 0
            || observed_rows.insert(row.bucket, row).is_some()
        {
            return Err(CandleError::Unavailable);
        }
    }
    let items = (window.from..window.to)
        .step_by(MINUTE as usize)
        .map(|time| {
            let complete = witnesses
                .iter()
                .any(|m| m.pool_id == window.pool_id && m.starts_at == time);
            match observed_rows.remove(&time) {
                Some(row) if !row.valid => missing(time, "no-data"),
                Some(_) if usd => missing(time, "no-usd-price"),
                Some(row) => quote_candle(time, row, complete),
                None if complete => Candle::NoTrades {
                    time,
                    coverage: "complete",
                },
                None => missing(time, "no-data"),
            }
        })
        .collect();
    Ok(CandlePage {
        interval: "1m",
        subject: Subject {
            base: observed.base,
            quote: if usd { "USD".into() } else { observed.quote },
        },
        unit: if usd { "usd" } else { "quote" },
        usd_coverage: usd.then_some("none"),
        items,
        // A window is bounded explicitly. Do not infer older coverage from this read.
        older: None,
        as_of,
    })
}

/// Read an already-admitted CLMM pool and revision. Callers own deployment
/// identity and trusted, same-snapshot coverage. Use no witnesses if absent.
pub async fn read(
    pool: &PgPool,
    window: ClosedWindow,
    decoder_revision: i16,
    witnesses: &[WitnessedMinute],
) -> Result<CandlePage, CandleError> {
    let now = unix_seconds().map_err(|_| CandleError::Unavailable)?;
    if !valid(window, now) || decoder_revision <= 0 || witnesses.len() > 60 {
        return Err(CandleError::InvalidWindow);
    }
    let mut tx = read_transaction(pool)
        .await
        .map_err(|_| CandleError::Unavailable)?;
    let raw: String = sqlx::query_scalar(include_str!("solana_clmm_candles.sql"))
        .bind(window.pool_id)
        .bind(window.from)
        .bind(window.to)
        .bind(decoder_revision)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| CandleError::Unavailable)?
        .ok_or(CandleError::UnwitnessedPool)?;
    let observed = serde_json::from_str(&raw).map_err(|_| CandleError::Unavailable)?;
    tx.commit().await.map_err(|_| CandleError::Unavailable)?;
    project(window, observed, witnesses, now)
}
