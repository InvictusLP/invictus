//! `GET /v1/me/portfolio/summary`: the open positions' value and health from the worker's valuation, and the realized
//! results from the rollup. A figure that is not stored is unavailable with its reason, never 0.
use std::collections::BTreeMap;

use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use invictus_protocols::Int;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    chain_slug,
    measurement::{Freshness, Measured, unavailable},
    positions::{Check, HOLDING_WALLET},
    ratio,
    results::{
        Asked, Built, NOT_BUILT, ON_CHAIN, ROLLUP, built, named, percent, pools, require_chain,
        stored,
    },
    settings::Setting,
    store::{Param, Statement, parse},
    unix_seconds,
};

const HEAT_DAYS: i64 = 182;
const SLICES: usize = 8;
const PENDING: &str = "a position can't be confirmed yet";

/// How an account's open positions are shown.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Portfolio {
    /// A position whose pool price is within this many percent of its range's width from an end is near its edge.
    pub(super) near_edge_percent: i64,
    pub(super) positions_page: PositionsPage,
}

/// The positions of a page when the caller names no limit, and the most a caller may ask for.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PositionsPage {
    pub(super) default: i64,
    pub(super) max: i64,
}

impl Setting for Portfolio {
    const KEY: &str = "api.portfolio";
    fn defaults() -> Value {
        json!({"nearEdgePercent": 10, "positionsPage": {"default": 20, "max": 100}})
    }
    fn is_valid(&self) -> bool {
        (1..=50).contains(&self.near_edge_percent)
            && (1..=100).contains(&self.positions_page.default)
            && (1..=100).contains(&self.positions_page.max)
    }
}

/// The open valuations of one chain, protocol and range state, summed by the store so no position travels.
#[derive(Deserialize)]
struct Group {
    caip2: String,
    protocol: String,
    bucket: String,
    positions: u64,
    value: Option<String>,
    unvalued: u64,
    stale: u64,
    oldest: i64,
}

fn groups() -> String {
    format!(
        "SELECT ch.caip2, pr.slug AS protocol,
  CASE WHEN NOT va.in_range THEN 'out'
       WHEN least(va.pool_tick - pos.range_lower, pos.range_upper - va.pool_tick)::bigint * 100
            <= (pos.range_upper - pos.range_lower)::bigint * $2::bigint THEN 'near'
       ELSE 'in' END AS bucket,
  count(*) AS positions, sum(va.value_usd)::text AS value,
  count(*) FILTER (WHERE va.value_state = 'unavailable') AS unvalued,
  count(*) FILTER (WHERE va.value_state = 'stale') AS stale, extract(epoch FROM min(va.as_of))::bigint AS oldest
FROM portfolio.holdings h
JOIN portfolio.valuations va ON va.holding_id = h.id
JOIN market.positions pos ON pos.position_id = h.position_id
JOIN market.pools p ON p.pool_id = pos.pool_id
JOIN network.chains ch ON ch.chain_no = p.chain_no
JOIN dex.variants v ON v.variant_id = p.variant_id
JOIN dex.protocols pr ON pr.protocol_id = v.protocol_id
{HOLDING_WALLET}
WHERE h.status = 'open' AND {ON_CHAIN}
GROUP BY ch.caip2, pr.slug, bucket"
    )
}

/// Each open holding: what collecting would pay now, and what it made so far. That is its value, what is uncollected and
/// all it paid out, less what was put in. A figure with a part that is not known is null.
fn earnings() -> String {
    let worth = |i: u8| {
        format!(
            "CASE WHEN u.a{i} = 0 THEN 0 WHEN pr{i}.state IN ('exact', 'stale')
      THEN u.a{i} / 10::numeric ^ t{i}.decimals * pr{i}.price_usd END"
        )
    };
    format!(
        "SELECT h.id, p.pool_id, h.capital_usd AS capital, x.unclaimed,
    va.value_usd + x.unclaimed + h.exit_usd + h.fees_usd - h.capital_usd AS pnl,
    va.value_state = 'stale' OR u.a0 > 0 AND pr0.state = 'stale' OR u.a1 > 0 AND pr1.state = 'stale' AS stale,
    least(u.at, extract(epoch FROM va.as_of)::bigint) AS at
  FROM portfolio.holdings h
  JOIN market.positions pos ON pos.position_id = h.position_id
  JOIN market.pools p ON p.pool_id = pos.pool_id
  JOIN asset.tokens t0 ON t0.token_id = p.token0_id
  JOIN asset.tokens t1 ON t1.token_id = p.token1_id
  LEFT JOIN asset.prices pr0 ON pr0.token_id = p.token0_id
  LEFT JOIN asset.prices pr1 ON pr1.token_id = p.token1_id
  LEFT JOIN portfolio.valuations va ON va.holding_id = h.id
  CROSS JOIN LATERAL (SELECT (pos.state#>>'{{unclaimed,amounts,0}}')::numeric AS a0,
    (pos.state#>>'{{unclaimed,amounts,1}}')::numeric AS a1, (pos.state#>>'{{unclaimed,at}}')::bigint AS at) u
  CROSS JOIN LATERAL (SELECT {} + {} AS unclaimed) x
  {HOLDING_WALLET}
  WHERE h.status = 'open' AND {ON_CHAIN}",
        worth(0),
        worth(1)
    )
}

/// The sums over the open holdings, each null unless every one has the figure. No open holding answers all null.
#[derive(Deserialize)]
struct Earned {
    unclaimed: Option<String>,
    claimable: u64,
    pnl: Option<String>,
    capital: Option<String>,
    stale: Option<bool>,
    at: Option<i64>,
}

fn earned() -> String {
    let whole = |name: &str| {
        format!("CASE WHEN count({name}) = count(*) THEN sum({name})::text END AS {name}")
    };
    format!(
        "SELECT {}, count(*) FILTER (WHERE unclaimed > 0) AS claimable, {}, {}, bool_or(stale) AS stale, min(at) AS at
FROM ({}) open",
        whole("unclaimed"),
        whole("pnl"),
        whole("capital"),
        earnings()
    )
}

/// The holding with the most to claim.
#[derive(Deserialize)]
struct Largest {
    pool_id: i64,
    unclaimed: String,
    stale: Option<bool>,
    at: i64,
}

fn largest() -> String {
    format!(
        "SELECT pool_id, unclaimed::text AS unclaimed, stale, at FROM ({}) open WHERE unclaimed > 0 AND at IS NOT NULL
ORDER BY open.unclaimed DESC, id LIMIT 1",
        earnings()
    )
}

#[derive(Deserialize)]
struct Day {
    day: String,
    realized: Option<String>,
    partial: bool,
    in_period: bool,
}

#[derive(Deserialize)]
struct Count {
    n: u64,
}

/// A figure over groups, and its text when there is one, for the shares.
struct Sum {
    usd: Measured<String>,
    text: Option<String>,
}

/// Decimal texts added exactly, to the six places a USD figure keeps.
fn add<'a>(values: impl IntoIterator<Item = &'a str>) -> Result<String, ReadError> {
    let mut total = ratio::read("0")?;
    for value in values {
        total = ratio::add(&total, &ratio::read(value)?);
    }
    ratio::trimmed(&total, 6)
}

fn sum(groups: &[&Group], pending: u64, fresh: Freshness) -> Result<Sum, ReadError> {
    let missing = |reason| {
        Ok(Sum {
            usd: unavailable(reason)?,
            text: None,
        })
    };
    if pending > 0 {
        return missing(PENDING);
    }
    let Some(oldest) = groups.iter().map(|group| group.oldest).min() else {
        return missing("no open position has been valued yet");
    };
    let values: Option<Vec<_>> = groups
        .iter()
        .map(|group| group.value.as_deref().filter(|_| group.unvalued == 0))
        .collect();
    let Some(values) = values else {
        return missing("a position could not be valued");
    };
    let text = add(values)?;
    let is_stale = groups.iter().any(|group| group.stale > 0);
    Ok(Sum {
        usd: fresh.seen(text.clone(), oldest, is_stale)?,
        text: Some(text),
    })
}

/// `part` of `whole` in percent, to four places; `None` without a value above zero to compare to.
fn share(part: &Sum, whole: &Sum) -> Result<Option<String>, ReadError> {
    let (Some(part), Some(whole)) = (&part.text, &whole.text) else {
        return Ok(None);
    };
    let (part, whole) = (ratio::read(part)?, ratio::read(whole)?);
    if whole.numerator <= Int::ZERO {
        return Ok(None);
    }
    let percent = ratio::percent(
        part.numerator * whole.denominator,
        part.denominator * whole.numerator,
    )?;
    ratio::write(&percent, 4).map(Some)
}

/// The groups by `key`, the largest value first and an unvalued one last.
fn slices(
    groups: &[Group],
    total: &Sum,
    pending: u64,
    fresh: Freshness,
    key: impl Fn(&Group) -> Result<String, ReadError>,
) -> Result<Vec<Value>, ReadError> {
    let mut by_key: BTreeMap<String, Vec<&Group>> = BTreeMap::new();
    for group in groups {
        by_key.entry(key(group)?).or_default().push(group);
    }
    let mut parts = Vec::new();
    for (key, groups) in by_key {
        let part = sum(&groups, pending, fresh)?;
        let value = part.text.as_deref().map(ratio::read).transpose()?;
        parts.push((key, part, value));
    }
    // A stable sort, so equal ones stay in the order of their keys.
    parts.sort_by(|(_, _, left), (_, _, right)| match (left, right) {
        (Some(left), Some(right)) => ratio::less(left, right).cmp(&ratio::less(right, left)),
        (left, right) => right.is_some().cmp(&left.is_some()),
    });
    parts
        .iter()
        .take(SLICES)
        .map(|(key, part, _)| {
            Ok(json!({"key": key, "label": key, "valueUsd": part.usd, "percent": share(part, total)?}))
        })
        .collect()
}

async fn read(state: super::State, caller: Caller, asked: Asked) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let settings = state.settings.now();
    let fresh = Freshness::new(now, settings.market.stale_after_seconds)?;
    let period = asked.period("7d", now);
    let today = "(to_timestamp($2::bigint) AT TIME ZONE 'UTC')::date";
    let days = format!(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, partial,
           day > {today} - $3::bigint::int AS in_period
         FROM portfolio.days WHERE {ROLLUP} AND day > {today} - {HEAT_DAYS} AND day <= {today}
         ORDER BY portfolio.days.day"
    );
    let near = Param::Integer(settings.portfolio.near_edge_percent);
    let span = vec![
        asked.chain(),
        Param::Integer(now),
        Param::Integer(period.days),
    ];
    let wallets =
        "SELECT count(*) AS n FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch'";
    let statements = [
        asked.known_chain(),
        Check::of(ON_CHAIN, vec![asked.chain()]),
        Statement::new(groups(), vec![asked.chain(), near]),
        Statement::new(days, span),
        built(asked.chain()),
        Statement::new(wallets, Vec::new()),
        Statement::new(earned(), vec![asked.chain()]),
        pools(&largest(), vec![asked.chain()]),
        Statement::new(largest(), vec![asked.chain()]),
    ];
    let [
        known,
        check,
        groups,
        days,
        built,
        wallets,
        earned,
        largest_pool,
        largest,
    ] = state.store.read_as(&caller, statements).await?;
    require_chain(&known)?;
    let pending = Check::pending(&check)?;
    // One position that is not confirmed leaves no figure of the open ones whole, a count included.
    let whole = pending == 0;
    let groups: Vec<Group> = if whole { parse(&groups)? } else { Vec::new() };
    let days: Vec<Day> = parse(&days)?;
    let built: Option<Built> = parse(&built)?.pop();
    let Count { n: wallets } = parse(&wallets)?.pop().ok_or(ReadError::InvalidOutput)?;

    let total = sum(&groups.iter().collect::<Vec<_>>(), pending, fresh)?;
    let bucket = |name: &str| {
        let own: Vec<_> = groups.iter().filter(|group| group.bucket == name).collect();
        // No position in a state is a measured zero of it, not a missing figure.
        let part = if own.is_empty() && whole {
            Sum {
                usd: stored(Some("0"), fresh.now, "")?,
                text: Some("0".to_owned()),
            }
        } else {
            sum(&own, pending, fresh)?
        };
        let positions: u64 = own.iter().map(|group| group.positions).sum();
        let shown = json!({"positions": whole.then_some(positions), "valueUsd": part.usd, "percent": share(&part, &total)?});
        Ok::<_, ReadError>((positions, shown))
    };
    let (inside, near, out) = (bucket("in")?, bucket("near")?, bucket("out")?);

    let at = built.as_ref().map(|built| built.at);
    let valued = |day: &Day| {
        day.realized
            .clone()
            .filter(|_| at.is_some() && !day.partial)
    };
    let shown = |day: &Day| {
        let usd = match (at, valued(day)) {
            (None, _) => unavailable(NOT_BUILT)?,
            (Some(at), value) => stored(
                value.as_deref(),
                at,
                "an amount of the day could not be valued",
            )?,
        };
        Ok::<_, ReadError>(json!({"day": day.day, "valueUsd": usd}))
    };
    let in_period: Vec<_> = days.iter().filter(|day| day.in_period).collect();
    let mut results = Vec::new();
    for day in &in_period {
        if let Some(text) = valued(day) {
            results.push((&day.day, ratio::read(&text)?, text));
        }
    }
    let best = results.iter().reduce(|top, day| {
        if ratio::less(&top.1, &day.1) {
            day
        } else {
            top
        }
    });
    let realized = match at {
        _ if in_period.is_empty() => unavailable("no day of the period has a result")?,
        Some(at) if results.len() == in_period.len() => {
            let text = add(results.iter().map(|(_, _, text)| text.as_str()))?;
            stored(Some(&text), at, "")?
        }
        _ => unavailable("a day of the period could not be valued")?,
    };
    let all_time = match &built {
        None => unavailable(NOT_BUILT)?,
        Some(built) => {
            let value = built.realized.as_deref().filter(|_| !built.partial);
            stored(value, built.at, "a result could not be valued")?
        }
    };
    let not_stored = |what: &str| unavailable::<String>(&format!("{what} is not stored yet"));
    let earned: Earned = parse(&earned)?.pop().ok_or(ReadError::InvalidOutput)?;
    let is_stale = earned.stale == Some(true);
    let unclaimed = match (&earned.unclaimed, earned.at) {
        _ if pending > 0 => unavailable(PENDING)?,
        (Some(value), Some(at)) => fresh.seen(add([value.as_str()])?, at, is_stale)?,
        _ => not_stored("the unclaimed fees")?,
    };
    let pools = named(&largest_pool, fresh)?;
    let largest = match parse::<Largest>(&largest)?.pop().filter(|_| whole) {
        Some(row) => pools
            .get(&row.pool_id)
            .map(|pool| {
                let usd = add([row.unclaimed.as_str()])?;
                let usd = fresh.seen(usd, row.at, row.stale == Some(true))?;
                Ok::<_, ReadError>(json!({"pool": pool, "valueUsd": usd}))
            })
            .transpose()?,
        None => None,
    };
    // What the open positions made and what the closed ones did, before gas, over all that was put in.
    let closed = built
        .as_ref()
        .filter(|built| !built.partial)
        .and_then(|built| Some((built.realized.as_deref()?, built.capital.as_deref()?)));
    let (pnl, returned) = match (&earned.pnl, &earned.capital, earned.at, closed) {
        _ if pending > 0 => (unavailable(PENDING)?, unavailable(PENDING)?),
        (Some(pnl), Some(capital), Some(at), Some((realized, spent))) => {
            let (pnl, capital) = (
                add([pnl.as_str(), realized])?,
                add([capital.as_str(), spent])?,
            );
            let percent = match percent(Some(&pnl), Some(&capital), now.unsigned_abs())? {
                Measured::Exact { value, .. } => fresh.seen(value, at, is_stale)?,
                other => other,
            };
            (fresh.seen(pnl, at, is_stale)?, percent)
        }
        _ => {
            let missing = "the profit and loss of open positions";
            (not_stored(missing)?, not_stored(missing)?)
        }
    };
    let live = groups.iter().map(|group| group.oldest).min().unwrap_or(now);
    let rollup = at.map_or(0, |at| i64::try_from(at).unwrap_or(0));
    let count = |wanted: fn(&Int) -> bool| {
        results
            .iter()
            .filter(|(_, value, _)| wanted(&value.numerator))
            .count()
    };
    let list =
        |days: &mut dyn Iterator<Item = &Day>| days.map(shown).collect::<Result<Vec<_>, _>>();
    Ok(json!({
        "period": period.name,
        "portfolioValueUsd": not_stored("the wallet balance part of the value")?,
        "portfolioChangePercent": not_stored("the value history")?,
        "portfolioTodayUsd": not_stored("the value history")?,
        "activeLiquidityUsd": total.usd,
        "activeLiquidityChangePercent": not_stored("the value history")?,
        "activeRanges": whole.then_some(inside.0 + near.0),
        "pending": pending,
        "totalPnlUsd": pnl,
        "totalReturnPercent": returned,
        "realizedAllTimeUsd": all_time,
        "walletBalanceUsd": not_stored("the wallet balance")?,
        "wallets": wallets,
        "realized": list(&mut in_period.iter().copied())?,
        "realizedUsd": realized,
        "profitDays": count(|value| *value > Int::ZERO),
        "lossDays": count(|value| *value < Int::ZERO),
        "bestDay": best.map(|(day, _, text)| json!({"day": day, "valueUsd": text})),
        "heat": list(&mut days.iter())?,
        "unclaimedFeesUsd": unclaimed,
        "unclaimed": {"positions": whole.then_some(earned.claimable), "largest": largest},
        "health": {"inRange": inside.1, "nearEdge": near.1, "outOfRange": out.1},
        "allocation": {
            "chain": slices(&groups, &total, pending, fresh, |group| chain_slug(&group.caip2).map(str::to_owned))?,
            "protocol": slices(&groups, &total, pending, fresh, |group| Ok(group.protocol.clone()))?,
            "token": [],
        },
        "pools": [],
        "asOf": live.max(rollup),
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || Asked::parse(raw.as_deref());
    account::answer(state, &headers, "getPortfolioSummary", query, read).await
}
