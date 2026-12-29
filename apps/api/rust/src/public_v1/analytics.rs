//! `GET /v1/pools/{pool}/analytics`: daily fees and volume, from the stored days.
use std::collections::{BTreeMap, HashMap};

use axum::{
    extract::{Path, State, rejection::PathRejection},
    http::HeaderMap,
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    card::amount,
    http::Policy,
    measurement::{Freshness, Measured, decimal, nonnegative_integer, unavailable},
    path::{self, StoredPool},
    ratio,
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getPoolAnalytics",
    max_age: 10,
    stale: 60,
};
const DAY: i64 = 86_400;
const READ_DAYS: &str = "
SELECT extract(epoch FROM day)::bigint AS day, fees_usd::text AS fees_usd, volume_usd::text AS volume_usd
FROM market.pool_days
WHERE pool_id = $1::bigint AND day >= to_timestamp($2::bigint)";
const READ_WINDOW: &str = "
SELECT fee_apr::text AS fee_apr, volume_usd::text AS volume_usd, tvl_usd::text AS tvl_usd,
       extract(epoch FROM as_of)::bigint AS as_of
FROM market.pool_windows
WHERE pool_id = $1::bigint AND timeframe = '1d'";

#[derive(Deserialize)]
struct Day {
    day: i64,
    fees_usd: Option<String>,
    volume_usd: Option<String>,
}

#[derive(Deserialize)]
struct Window {
    fee_apr: Option<String>,
    volume_usd: Option<String>,
    tvl_usd: Option<String>,
    as_of: i64,
}

/// Volume over liquidity to six places; unavailable without both or with no liquidity.
fn turnover(window: Option<&Window>, fresh: Freshness) -> Result<Measured<String>, ReadError> {
    let Some(window) = window else {
        return unavailable("no figures stored for the last day");
    };
    let (Some(volume), Some(tvl)) = (&window.volume_usd, &window.tvl_usd) else {
        return unavailable("volume or liquidity is not stored");
    };
    let tvl = ratio::read(tvl)?;
    if ratio::is_zero(&tvl) {
        return unavailable("the pool holds no liquidity");
    }
    let turned = ratio::multiply(&ratio::read(volume)?, &ratio::inverse(&tvl)?);
    fresh.seen(ratio::write(&turned, 6)?, window.as_of, false)
}

/// The last `shown` UTC days, oldest first, one entry per day. A day the worker stored no value for is `unavailable`:
/// a gap on the chart, never zero.
fn series(
    shown: i64,
    days: &BTreeMap<i64, &Day>,
    pick: fn(&Day) -> Option<&str>,
    now: i64,
) -> Result<Vec<Value>, ReadError> {
    let today = now - now % DAY;
    (0..shown)
        .rev()
        .map(|back| {
            let day = today - back * DAY;
            let value = match days.get(&day).copied().and_then(pick) {
                // A closed day is final, so it is never stale; it was read when the day ended, today's as of now.
                Some(value) => Measured::Exact {
                    value: decimal(value)?,
                    observed_at: nonnegative_integer(now.min(day + DAY))?,
                },
                None => unavailable("no value stored for this day")?,
            };
            Ok(json!({"day": day, "value": value}))
        })
        .collect()
}

async fn read(state: super::State, pool: StoredPool) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let (now, shown) = (unix_seconds()?, settings.market.analytics_days);
    let first = now - now % DAY - (shown - 1) * DAY;
    let id = Param::Integer(pool.pool_id);
    let [days, window] = state
        .store
        .read([
            Statement::new(READ_DAYS, vec![id.clone(), Param::Integer(first)]),
            Statement::new(READ_WINDOW, vec![id]),
        ])
        .await?;
    let days: Vec<Day> = parse(&days)?;
    let days: BTreeMap<i64, &Day> = days.iter().map(|row| (row.day, row)).collect();
    let window = parse::<Window>(&window)?.pop();
    let fresh = Freshness::new(now, settings.market.stale_after_seconds)?;
    Ok(json!({
        "windowDays": shown,
        "feeAprPercent": amount(
            window.as_ref().and_then(|row| row.fee_apr.as_deref()),
            window.as_ref().map(|row| row.as_of),
            "no fee APR stored for the last day",
            fresh,
        )?,
        "volumeToTvl": turnover(window.as_ref(), fresh)?,
        "feesUsd": series(shown, &days, |day| day.fees_usd.as_deref(), now)?,
        "volumeUsd": series(shown, &days, |day| day.volume_usd.as_deref(), now)?,
        "asOf": now,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    path::answer(state, path, &headers, POLICY, read).await
}
