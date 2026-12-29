//! `GET /v1/me/portfolio/history`: a further page of a period's closed results, grouped as asked.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    http::Problem,
    measurement::Freshness,
    results::{Asked, ROWS, Rows, require_chain},
    unix_seconds,
};

fn parse_query(raw: Option<&str>) -> Result<(Asked, Page), Problem> {
    let asked = Asked::parse_further(raw)?;
    let page = Page::new(asked.cursor.as_deref(), ROWS)?;
    Ok((asked, page))
}

async fn read(
    state: super::State,
    caller: Caller,
    (asked, page): (Asked, Page),
) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, state.settings.now().market.stale_after_seconds)?;
    let rows = Rows::new(asked.group, &asked.period("30d", now), page.offset);
    let [results, pools, tokens] = rows.statements();
    let statements = [asked.known_chain(), results, pools, tokens];
    let [known, results, pools, tokens] = state.store.read_as(&caller, statements).await?;
    require_chain(&known)?;
    let (rows, next) = rows.wire([&results, &pools, &tokens], fresh)?;
    Ok(json!({"rows": rows, "nextCursor": next, "asOf": now}))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listPortfolioHistory", query, read).await
}
