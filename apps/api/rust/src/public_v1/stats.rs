//! `GET /v1/pools/{pool}/stats`: trading by window, from the stored windows.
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
    card::{amount, figure, minute_window},
    http::Policy,
    measurement::{Freshness, nonnegative_integer},
    path::{self, StoredPool},
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getPoolStats",
    max_age: 10,
    stale: 60,
};
/// The window as the contract names it, the stored one it is read from, and its length in seconds.
const WINDOWS: [(&str, &str, u64); 3] =
    [("5m", "5m", 300), ("1h", "1h", 3_600), ("24h", "1d", DAY)];
const DAY: u64 = 86_400;
const READ: &str = "
SELECT timeframe, price_change_pct::text AS price_change_pct, volume_usd::text AS volume_usd, swaps, buys,
       net_flow_usd::text AS net_flow_usd, volatility_pct::text AS volatility_pct,
       active_tvl_usd::text AS active_tvl_usd, traders_low, traders_high, floor(extract(epoch FROM as_of))::bigint AS as_of,
       extract(epoch FROM (sources->>'starts_at')::timestamptz)::bigint AS window_start
FROM market.pool_windows
WHERE pool_id = $1::bigint AND timeframe = ANY($2::text[])";

#[derive(Deserialize)]
struct Row {
    timeframe: String,
    price_change_pct: Option<String>,
    volume_usd: Option<String>,
    swaps: Option<u64>,
    buys: Option<u64>,
    net_flow_usd: Option<String>,
    volatility_pct: Option<String>,
    active_tvl_usd: Option<String>,
    traders_low: Option<u64>,
    traders_high: Option<u64>,
    as_of: i64,
    window_start: Option<i64>,
}

/// The statistics from the stored windows. A window longer than the pool's life is `unavailable`, never a partial
/// figure; so is a window the worker has not stored.
fn stats(rows: &[Row], created_at: Option<i64>, fresh: Freshness) -> Result<Value, ReadError> {
    let by_frame: BTreeMap<&str, &Row> = rows
        .iter()
        .map(|row| (row.timeframe.as_str(), row))
        .collect();
    let age = created_at.map(|at| i128::from(fresh.now) - i128::from(at));
    let too_young = |length: u64| age.is_some_and(|age| age < i128::from(length));
    let mut windows = Vec::with_capacity(WINDOWS.len());
    for (window, frame, length) in WINDOWS {
        let row = by_frame.get(frame).copied().filter(|_| !too_young(length));
        let absent = if too_young(length) {
            Some("the pool is younger than the window")
        } else if row.is_none() {
            Some("no figures stored for this window")
        } else {
            None
        };
        let at = row.map(|row| row.as_of);
        let text = |pick: fn(&Row) -> Option<&str>, reason| {
            amount(row.and_then(pick), at, absent.unwrap_or(reason), fresh)
        };
        let swaps = row
            .and_then(|row| row.swaps.zip(row.buys))
            .map(|(total, buys)| json!({"total": total, "buys": buys}));
        let mut figures = json!({
            "window": window,
            "priceChangePercent": text(|row| row.price_change_pct.as_deref(), "no price change stored")?,
            "swaps": figure(swaps, at, absent.unwrap_or("no swap count stored"), fresh)?,
            "volumeUsd": text(|row| row.volume_usd.as_deref(), "no volume stored")?,
            "netFlowUsd": text(|row| row.net_flow_usd.as_deref(), "no net flow stored")?,
        });
        minute_window(&mut figures, row.and_then(|r| r.window_start), at)?;
        windows.push(figures);
    }
    let day = by_frame.get("1d").copied().filter(|_| !too_young(DAY));
    let reason = if too_young(DAY) {
        "the pool is younger than a day"
    } else {
        "no figures stored for the last day"
    };
    let at = day.map(|row| row.as_of);
    let traders = day
        .and_then(|row| row.traders_low.zip(row.traders_high))
        .map(|(low, high)| json!({"low": low, "high": high}));
    let as_of = match rows.iter().map(|row| row.as_of).min() {
        Some(oldest) => nonnegative_integer(oldest)?,
        None => fresh.now,
    };
    Ok(json!({
        "windows": windows,
        "volatilityPercent": amount(day.and_then(|row| row.volatility_pct.as_deref()), at, reason, fresh)?,
        "activeTvlUsd": amount(day.and_then(|row| row.active_tvl_usd.as_deref()), at, reason, fresh)?,
        "traders24h": figure(traders, at, reason, fresh)?,
        "asOf": as_of,
    }))
}

async fn read(state: super::State, pool: StoredPool) -> Result<Value, ReadError> {
    let frames = WINDOWS.map(|(_, frame, _)| frame.to_owned()).to_vec();
    let params = vec![Param::Integer(pool.pool_id), Param::Texts(frames)];
    let [rows] = state.store.read([Statement::new(READ, params)]).await?;
    let stale_after = state.settings.now().market.stale_after_seconds;
    let fresh = Freshness::new(unix_seconds()?, stale_after)?;
    stats(&parse::<Row>(&rows)?, pool.created_at, fresh)
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    path::answer(state, path, &headers, POLICY, read).await
}
