//! `GET /v1/search`: pools by pair symbols or by an address, from the stored cards. Not cached, as in TypeScript.
use axum::{
    Json,
    extract::{RawQuery, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError, address,
    card::{self, COLUMNS, Card, JOINS},
    http::{JSON, Problem},
    input::Input,
    measurement::{Freshness, nonnegative_integer},
    store::{Param, Statement, parse},
    tokens::{literal, search_text},
    unix_seconds,
};

/// The fields of a pool's card that a hit shows; its volume is of the last hour and its APR of the last day.
const SHOWN: [&str; 15] = [
    "identity",
    "base",
    "quote",
    "feePercent",
    "spacing",
    "launchpad",
    "hook",
    "tags",
    "priceUsd",
    "createdAt",
    "tokenCreatedAt",
    "marketCapUsd",
    "tvlUsd",
    "feeAprPercent",
    "sources",
];

struct Query {
    text: String,
    limit: i64,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let text = input.text("q", 0, 80, Some(""));
    let limit = input.integer("limit", 1, 20, 8);
    input.finish()?;
    Ok(Query {
        text: search_text(&text.unwrap_or_default()),
        limit,
    })
}

impl Query {
    /// The deepest pools for no text, the pools at an address, those of a pair by symbols, or those of one symbol.
    /// Better matches come first, then liquidity. A pool no hit can show takes no place of the limit.
    fn statement(&self) -> Statement {
        let text = &self.text;
        let mut params = vec![Param::Integer(self.limit)];
        let mut param = |value: Param| {
            params.push(value);
            format!("${}", params.len())
        };
        // The white space of JavaScript's `\s`.
        let parts =
            |c: char| matches!(c, '/' | '-' | '\u{feff}') || (c.is_whitespace() && c != '\u{85}');
        let mut words = text.split(parts).filter(|word| !word.is_empty());
        let reference = address::evm(text, &[20, 32]).or_else(|| address::account(text));
        let (matched, rank, filter) = if text.is_empty() {
            ("'pair'".to_owned(), String::new(), "TRUE".to_owned())
        } else if let Some(reference) = reference {
            let at = format!("{}::bytea", param(Param::Bytes(Some(reference))));
            (
                format!("CASE WHEN p.pool_ref = {at} THEN 'pool' ELSE 'token' END"),
                format!("CASE WHEN p.pool_ref = {at} THEN 0 ELSE 1 END, "),
                format!("(p.pool_ref = {at} OR bt.address = {at} OR qt.address = {at})"),
            )
        } else {
            let first = words.next().unwrap_or_default();
            let mut like = |text: String| format!("{}::text", param(text.as_str().into()));
            let prefix = like(format!("{}%", literal(first)));
            if let Some(second) = words.next() {
                let second = like(format!("{}%", literal(second)));
                let both = format!("(bt.symbol ILIKE {prefix} AND qt.symbol ILIKE {second})");
                ("'pair'".to_owned(), String::new(), both)
            } else {
                let lower = like(first.to_lowercase());
                let inside = like(format!("%{}%", literal(first)));
                let rank = format!(
                    "CASE WHEN lower(bt.symbol) = {lower} THEN 0 WHEN bt.symbol ILIKE {prefix} THEN 1
  WHEN lower(qt.symbol) = {lower} OR qt.symbol ILIKE {prefix} THEN 2 ELSE 3 END, "
                );
                let either = format!("(bt.symbol ILIKE {inside} OR qt.symbol ILIKE {prefix})");
                ("'pair'".to_owned(), rank, either)
            }
        };
        Statement::new(
            format!(
                "SELECT {COLUMNS}, hw.volume_usd::text AS hour_volume,
  extract(epoch FROM hw.as_of)::bigint AS hour_as_of, {matched} AS matched
FROM market.pool_cards c {JOINS}
  LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'
  LEFT JOIN market.pool_windows hw ON hw.pool_id = c.pool_id AND hw.timeframe = '1h'
WHERE {filter} AND bt.symbol IS NOT NULL AND bt.name IS NOT NULL AND bt.decimals IS NOT NULL
  AND qt.symbol IS NOT NULL AND qt.name IS NOT NULL AND qt.decimals IS NOT NULL
ORDER BY {rank}c.tvl_usd DESC NULLS LAST, c.pool_id
LIMIT $1::bigint"
            ),
            params,
        )
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Matched {
    Pair,
    Pool,
    Token,
}

#[derive(Deserialize)]
struct Row {
    #[serde(flatten)]
    card: Card,
    hour_volume: Option<String>,
    hour_as_of: Option<i64>,
    matched: Matched,
}

impl Row {
    fn wire(&self, fresh: Freshness) -> Result<Option<Value>, ReadError> {
        let Some(Value::Object(mut hit)) = self.card.wire(fresh)? else {
            return Ok(None);
        };
        hit.retain(|name, _| SHOWN.contains(&name.as_str()));
        let volume = self.hour_volume.as_deref();
        let volume = card::amount(
            volume,
            self.hour_as_of,
            "no figure for the last hour",
            fresh,
        )?;
        hit.insert("volumeUsd".to_owned(), json!(volume));
        hit.insert("matched".to_owned(), json!(self.matched));
        Ok(Some(hit.into()))
    }
}

async fn find(state: &super::State, query: Query) -> Result<Value, ReadError> {
    let [rows] = state.store.read([query.statement()]).await?;
    let rows: Vec<Row> = parse(&rows)?;
    let stale_after = state.settings.now().market.stale_after_seconds;
    let fresh = Freshness::new(unix_seconds()?, stale_after)?;
    let pools = rows
        .iter()
        .filter_map(|row| row.wire(fresh).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    let as_of = match rows.iter().map(|row| row.card.as_of).min() {
        Some(oldest) => nonnegative_integer(oldest)?,
        None => fresh.now,
    };
    Ok(json!({"pools": pools, "asOf": as_of}))
}

pub(super) async fn handle(State(state): State<super::State>, RawQuery(raw): RawQuery) -> Response {
    let query = match parse_query(raw.as_deref()) {
        Ok(query) => query,
        Err(problem) => return problem.into_response(),
    };
    match find(&state, query).await {
        Ok(found) => {
            let no_store = HeaderValue::from_static("no-store");
            let headers = [
                (header::CONTENT_TYPE, JSON),
                (header::CACHE_CONTROL, no_store),
            ];
            (headers, Json(found)).into_response()
        }
        Err(error) => Problem::from(error).into_response(),
    }
}
