//! `GET /v1/me/portfolio/performance`: the results of a period, its days from the rollup, its best and worst day, and
//! the first page of its closed results.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use invictus_carbon_events::{Int, Ratio};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    measurement::{Freshness, Measured, nonnegative_integer, unavailable},
    ratio,
    results::{
        Asked, Built, IN_PERIOD, NOT_BUILT, ON_CHAIN, ROLLUP, Rows, built, percent, require_chain,
        stored,
    },
    store::{Statement, parse},
    unix_seconds,
};

const CLOSES: usize = 200;
const HELD: &str = "FROM portfolio.holdings h
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id";
/// The rollup's days of the period, `$2` to `$3`.
const DAYS: &str = "day >= (to_timestamp($2::bigint) AT TIME ZONE 'UTC')::date
  AND day < (to_timestamp($3::bigint) AT TIME ZONE 'UTC')::date";

#[derive(Deserialize)]
struct Totals {
    closed: u64,
    wins: u64,
    capital: Option<String>,
    fees: Option<String>,
    realized: Option<String>,
    net: Option<String>,
    positions: u64,
    pools: u64,
    pairs: u64,
    tokens: u64,
    opened: u64,
    volume: Option<String>,
}

/// A sum is given only when every holding has the figure.
fn totals() -> String {
    let whole = |name: &str| {
        format!(
            "CASE WHEN count(h.{name}_usd) = count(*) THEN sum(h.{name}_usd)::text END AS {name}"
        )
    };
    format!(
        "SELECT count(*) AS closed, count(*) FILTER (WHERE h.net_usd > 0) AS wins, {}, {}, {}, {},
  count(DISTINCT pos.position_id) AS positions, count(DISTINCT p.pool_id) AS pools, count(DISTINCT p.pair_id) AS pairs,
  (SELECT count(DISTINCT t) FROM unnest(array_agg(p.token0_id) || array_agg(p.token1_id)) t) AS tokens,
  (SELECT count(*) {HELD} WHERE h.opened_at >= to_timestamp($2::bigint) AND h.opened_at < to_timestamp($3::bigint)
    AND {ON_CHAIN}) AS opened,
  (SELECT CASE WHEN count(*) > 0 AND count(volume_usd) = count(*) THEN sum(volume_usd)::text END
    FROM portfolio.days WHERE {ROLLUP} AND {DAYS}) AS volume
{HELD} WHERE {IN_PERIOD} AND {ON_CHAIN}",
        whole("capital"),
        whole("fees"),
        whole("realized"),
        whole("net")
    )
}

#[derive(Deserialize)]
struct Day {
    day: String,
    realized: Option<String>,
    profit: Option<String>,
    loss: Option<String>,
    cumulative: Option<String>,
    closed: u64,
    partial: bool,
}

impl Day {
    fn wire(&self, at: Option<u64>) -> Result<Value, ReadError> {
        let figures = (&self.realized, &self.profit, &self.loss, &self.cumulative);
        let result = match (at, figures) {
            (None, _) => unavailable(NOT_BUILT)?,
            (Some(observed_at), (Some(realized), Some(profit), Some(loss), Some(cumulative)))
                if !self.partial =>
            {
                Measured::Exact {
                    value: json!({
                        "realizedUsd": realized, "profitUsd": profit, "lossUsd": loss, "cumulativeUsd": cumulative,
                        "closed": self.closed,
                    }),
                    observed_at,
                }
            }
            _ => unavailable("an amount of the day could not be valued")?,
        };
        Ok(json!({"day": self.day, "result": result}))
    }
}

#[derive(Deserialize)]
struct Close {
    held: i64,
    capital: Option<String>,
    net: Option<String>,
    at: u64,
}

impl Close {
    fn wire(&self) -> Result<Value, ReadError> {
        let usd = |value: &Option<String>| {
            stored(value.as_deref(), self.at, "the position is not valued yet")
        };
        Ok(json!({
            "heldSeconds": nonnegative_integer(self.held)?,
            "capitalUsd": usd(&self.capital)?,
            "netUsd": usd(&self.net)?,
            "netPercent": percent(self.net.as_deref(), self.capital.as_deref(), self.at)?,
        }))
    }
}

/// The best (`DESC`) or the worst (`ASC`) valued day, compared exactly by the store.
fn extreme(order: &str) -> String {
    format!(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS \"valueUsd\" FROM portfolio.days
         WHERE {ROLLUP} AND {DAYS} AND realized_usd IS NOT NULL AND NOT partial
         ORDER BY realized_usd {order}, portfolio.days.day LIMIT 1"
    )
}

/// `total` over `count`, to six places toward zero.
fn average(total: Option<&str>, count: u64, now: u64) -> Result<Measured<String>, ReadError> {
    let Some(total) = total.filter(|_| count > 0) else {
        return unavailable("no valued position closed in the period");
    };
    let total = ratio::read(total)?;
    let mean = Ratio {
        numerator: total.numerator,
        denominator: total.denominator * Int::from(count),
    };
    Ok(Measured::Exact {
        value: ratio::write(&mean, 6)?,
        observed_at: now,
    })
}

async fn read(state: super::State, caller: Caller, asked: Asked) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, state.settings.now().market.stale_after_seconds)?;
    let period = asked.period("30d", now);
    let rows = Rows::new(asked.group, &period, 0);
    let days = format!(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, profit_usd::text AS profit,
           loss_usd::text AS loss, closed, partial,
           CASE WHEN count(realized_usd) OVER (ORDER BY day) = row_number() OVER (ORDER BY day)
             THEN sum(realized_usd) OVER (ORDER BY day)::text END AS cumulative
         FROM portfolio.days WHERE {ROLLUP} AND {DAYS} ORDER BY portfolio.days.day"
    );
    let closes = format!(
        "SELECT extract(epoch FROM h.closed_at - h.opened_at)::bigint AS held, h.capital_usd::text AS capital,
           h.net_usd::text AS net, extract(epoch FROM h.closed_at)::bigint AS at
         {HELD} WHERE {IN_PERIOD} AND {ON_CHAIN} ORDER BY h.closed_at DESC, h.id DESC LIMIT {CLOSES}"
    );
    let over = |sql: String| Statement::new(sql, period.params.clone());
    let [results, pools, tokens] = rows.statements();
    let statements = [
        asked.known_chain(),
        over(totals()),
        over(days),
        over(closes),
        over(extreme("DESC")),
        over(extreme("ASC")),
        built(asked.chain()),
        results,
        pools,
        tokens,
    ];
    let [
        known,
        totals,
        days,
        closes,
        best,
        worst,
        built,
        results,
        pools,
        tokens,
    ] = state.store.read_as(&caller, statements).await?;
    require_chain(&known)?;
    let totals: Totals = parse(&totals)?.pop().ok_or(ReadError::InvalidOutput)?;
    let at = parse::<Built>(&built)?.pop().map(|built| built.at);
    let (rows, next) = rows.wire([&results, &pools, &tokens], fresh)?;
    let reason = if totals.closed == 0 {
        "no position closed in the period"
    } else {
        "a closed position is not valued yet"
    };
    let usd = |value: &Option<String>| stored(value.as_deref(), fresh.now, reason);
    let volume = match at {
        None => unavailable(NOT_BUILT)?,
        Some(at) => stored(
            totals.volume.as_deref(),
            at,
            "a day of the period could not be valued",
        )?,
    };
    let (wins, closed) = (totals.wins, totals.closed);
    let win_rate = if closed == 0 {
        unavailable("no position closed in the period")?
    } else {
        percent(
            Some(&wins.to_string()),
            Some(&closed.to_string()),
            fresh.now,
        )?
        .map(|percent| Ok(json!({"percent": percent, "wins": wins, "closed": closed})))?
    };
    let day = |rows: &[String]| parse::<Value>(rows).map(|mut rows| rows.pop());
    Ok(json!({
        "period": period.name,
        "group": asked.group,
        "netPnlUsd": usd(&totals.net)?,
        "roiPercent": percent(totals.net.as_deref(), totals.capital.as_deref(), fresh.now)?,
        "feesEarnedUsd": usd(&totals.fees)?,
        "totalVolumeUsd": volume,
        "winRate": win_rate,
        "closedPositions": closed,
        "openedPositions": totals.opened,
        "expectedValueUsd": average(totals.net.as_deref(), closed, fresh.now)?,
        "days": parse::<Day>(&days)?.iter().map(|day| day.wire(at)).collect::<Result<Vec<_>, _>>()?,
        "bestDay": day(&best)?,
        "worstDay": day(&worst)?,
        "closes": parse::<Close>(&closes)?.iter().map(Close::wire).collect::<Result<Vec<_>, _>>()?,
        "counts": {
            "token": totals.tokens, "pair": totals.pairs, "pool": totals.pools, "position": totals.positions,
        },
        "rows": rows,
        "nextCursor": next,
        "total": {
            "capitalUsd": usd(&totals.capital)?,
            "feesUsd": usd(&totals.fees)?,
            "realizedUsd": usd(&totals.realized)?,
            "netUsd": usd(&totals.net)?,
            "closed": closed,
            "wins": wins,
        },
        "asOf": now,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || Asked::parse(raw.as_deref());
    account::answer(state, &headers, "getPortfolioPerformance", query, read).await
}
