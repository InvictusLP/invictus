//! `GET /v1/me/portfolio/calendar`: the results by UTC day of one month, from the stored rollup.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    http::Problem,
    measurement::{Freshness, Measured, unavailable},
    results::{
        Asked, Built, Closed, NOT_BUILT, ROLLUP, built, closed, named, pools, require_chain, stored,
    },
    store::{Param, Statement, parse},
    unix_seconds,
};

const RESULTS: usize = 200;
/// The month asked for (`$2`), or the one of `$3`.
const MONTH: &str =
    "coalesce($2::text, to_char(to_timestamp($3::bigint) AT TIME ZONE 'UTC', 'YYYY-MM'))";

fn parse_query(raw: Option<&str>) -> Result<Asked, Problem> {
    let asked = Asked::parse(raw)?;
    let is_month = |month: &String| {
        matches!(month.get(5..).unwrap_or_default(), "10" | "11" | "12")
            || matches!(month.as_bytes(), [.., b'0', b'1'..=b'9'])
    };
    if asked.month.as_ref().is_some_and(|month| !is_month(month)) {
        return Err(Problem::refused("invalid_month", "The month is YYYY-MM"));
    }
    Ok(asked)
}

#[derive(Deserialize)]
struct Dates {
    today: String,
    month: String,
    first: Option<String>,
}

#[derive(Deserialize)]
struct Day {
    day: String,
    realized: Option<String>,
    fees: Option<String>,
    volume: Option<String>,
    closed: u64,
    partial: bool,
}

#[derive(Deserialize)]
struct Sums {
    realized: Option<String>,
    fees: Option<String>,
    volume: Option<String>,
    profit_days: u64,
    loss_days: u64,
    unvalued: Option<bool>,
}

impl Day {
    fn wire(&self, at: Option<u64>) -> Result<Value, ReadError> {
        let result = match (at, &self.realized, &self.fees, &self.volume) {
            (Some(observed_at), Some(realized), Some(fees), Some(volume)) if !self.partial => {
                Measured::Exact {
                    value: json!({
                        "realizedUsd": realized, "feesUsd": fees, "volumeUsd": volume, "closed": self.closed,
                    }),
                    observed_at,
                }
            }
            (Some(_), ..) => unavailable("an amount of the day could not be valued")?,
            (None, ..) => unavailable(NOT_BUILT)?,
        };
        Ok(json!({"day": self.day, "result": result}))
    }
}

/// A day with an amount that could not be valued is unavailable, never zero, and so is the month's total over it.
/// Without the rollup's own time nothing is claimed as measured.
async fn read(state: super::State, caller: Caller, asked: Asked) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, state.settings.now().market.stale_after_seconds)?;
    let params = vec![
        asked.chain(),
        Param::Text(asked.month.clone()),
        Param::Integer(now),
    ];
    let start = format!("({MONTH} || '-01')::date");
    let days = format!(
        "FROM portfolio.days WHERE {ROLLUP} AND day >= {start} AND day < ({start} + interval '1 month')"
    );
    let dates = format!(
        "SELECT to_char(to_timestamp($3::bigint) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS today, {MONTH} AS month,
           (SELECT to_char(min(day), 'YYYY-MM') FROM portfolio.days WHERE {ROLLUP}) AS first"
    );
    let by_day = format!(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, realized_usd::text AS realized, fees_usd::text AS fees,
           volume_usd::text AS volume, closed, partial {days} ORDER BY day"
    );
    let sums = format!(
        "SELECT sum(realized_usd)::text AS realized, sum(fees_usd)::text AS fees, sum(volume_usd)::text AS volume,
           count(*) FILTER (WHERE realized_usd > 0) AS profit_days, count(*) FILTER (WHERE realized_usd < 0) AS loss_days,
           bool_or(realized_usd IS NULL OR fees_usd IS NULL OR volume_usd IS NULL OR partial) AS unvalued {days}"
    );
    let results = closed(&format!(
        "h.closed_at >= ({start}::timestamp AT TIME ZONE 'UTC')
           AND h.closed_at < (({start} + interval '1 month') AT TIME ZONE 'UTC')
         ORDER BY h.closed_at DESC, h.id DESC LIMIT {RESULTS}"
    ));
    let statements = [
        asked.known_chain(),
        Statement::new(dates, params.clone()),
        Statement::new(by_day, params.clone()),
        Statement::new(sums, params.clone()),
        built(asked.chain()),
        pools(&results, params.clone()),
        Statement::new(results, params),
    ];
    let [known, dates, days, sums, built, pools, results] =
        state.store.read_as(&caller, statements).await?;
    require_chain(&known)?;
    let one = ReadError::InvalidOutput;
    let dates: Dates = parse(&dates)?.pop().ok_or(one.clone())?;
    let sums: Sums = parse(&sums)?.pop().ok_or(one)?;
    let at = parse::<Built>(&built)?.pop().map(|built| built.at);
    let total = |value: &Option<String>| {
        let value = value.as_deref().filter(|_| sums.unvalued != Some(true));
        match (at, value) {
            (None, _) => unavailable(NOT_BUILT),
            (Some(at), Some(value)) => stored(Some(value), at, ""),
            (Some(_), None) if days.is_empty() => unavailable("no day of the month has a result"),
            (Some(_), None) => unavailable("a day of the month could not be valued"),
        }
    };
    let pools = named(&pools, fresh)?;
    let closed = parse::<Closed>(&results)?
        .iter()
        .filter_map(|row| row.wire(&pools).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let shown = parse::<Day>(&days)?
        .iter()
        .map(|day| day.wire(at))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "month": dates.month,
        "today": dates.today,
        "days": shown,
        "totals": {
            "realizedUsd": total(&sums.realized)?,
            "feesUsd": total(&sums.fees)?,
            "volumeUsd": total(&sums.volume)?,
            "profitDays": sums.profit_days,
            "lossDays": sums.loss_days,
        },
        "closed": closed,
        "firstMonth": dates.first,
        "asOf": now,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "getPortfolioCalendar", query, read).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_month_of_the_year_is_one() {
        for (month, good) in [
            ("2026-01", true),
            ("2026-10", true),
            ("2026-12", true),
            ("2026-00", false),
            ("2026-13", false),
            ("2026-20", false),
        ] {
            let query = format!("month={month}");
            assert_eq!(parse_query(Some(&query)).is_ok(), good, "{month}");
        }
    }
}
