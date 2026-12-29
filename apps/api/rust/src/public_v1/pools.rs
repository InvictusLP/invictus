//! `GET /v1/pools`: stored cards and windows, a page at a time by keyset. A request never counts pools.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    card::{COLUMNS, Card, JOINS},
    facets::{self, PROTOCOLS, TAGS},
    http::{Policy, Problem, cached},
    input::Input,
    measurement::{Freshness, decimal},
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "listPools",
    max_age: 5,
    stale: 30,
};
const TIMEFRAMES: [&str; 6] = ["5m", "15m", "30m", "1h", "4h", "1d"];

/// A market cap shown only once the token's supply exclusions were reviewed, as the row itself does.
const REVIEWED_CAP: &str =
    "CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd END";

/// A sort of the contract, its figure, and the type a cursor's value is read back as.
const SORTS: [(&str, &str, &str); 8] = [
    ("tvl", "c.tvl_usd", "numeric"),
    ("volume", "w.volume_usd", "numeric"),
    ("fees", "w.fees_usd", "numeric"),
    ("apr", "w.fee_apr", "numeric"),
    ("price", "c.price_usd", "numeric"),
    ("marketCap", REVIEWED_CAP, "numeric"),
    ("fdv", "c.fdv_usd", "numeric"),
    ("age", "c.pool_created_at", "timestamptz"),
];

/// Range filters: the query's `min`/`max` name, and the figure each bounds.
const RANGES: [(&str, &str); 10] = [
    ("MarketCapUsd", REVIEWED_CAP),
    ("TvlUsd", "c.tvl_usd"),
    ("VolumeUsd", "w.volume_usd"),
    ("FeesUsd", "w.fees_usd"),
    ("AprPercent", "w.fee_apr"),
    ("FeePercent", "c.fee_ppb::numeric / 10000000"),
    ("PriceChangePercent", "w.price_change_pct"),
    (
        "PoolAgeMinutes",
        "extract(epoch FROM now() - c.pool_created_at) / 60",
    ),
    (
        "TokenAgeHours",
        "extract(epoch FROM now() - c.token_created_at) / 3600",
    ),
    ("Spacing", "c.spacing"),
];

const fn bad_cursor() -> Problem {
    Problem::new(StatusCode::BAD_REQUEST, "invalid_input", "Invalid cursor")
}

/// Where the next page starts: the last row's sort value (none for a missing figure) and its pool id.
#[derive(Debug, PartialEq, Eq)]
struct Cursor {
    value: Option<String>,
    id: i64,
}

fn encode(sort: &str, value: Option<&str>, id: i64) -> String {
    URL_SAFE_NO_PAD.encode(json!([sort, value, id.to_string()]).to_string())
}

/// `2026-11-04 10:00:00.123456+00`, as Postgres writes a `timestamptz`.
fn is_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    let shape = |part: &[u8], pattern: &[u8]| {
        part.len() == pattern.len()
            && part.iter().zip(pattern).all(|(byte, expected)| {
                if *expected == b'0' {
                    byte.is_ascii_digit()
                } else {
                    byte == expected
                }
            })
    };
    let Some((clock, rest)) = bytes.split_at_checked(19) else {
        return false;
    };
    let Some(zone) = rest.iter().position(|b| matches!(b, b'+' | b'-')) else {
        return false;
    };
    let (fraction, offset) = rest.split_at(zone);
    let fraction = match fraction {
        [] => true,
        [b'.', digits @ ..] => {
            (1..=6).contains(&digits.len()) && digits.iter().all(u8::is_ascii_digit)
        }
        _ => false,
    };
    shape(clock, b"0000-00-00 00:00:00")
        && fraction
        && (shape(&offset[1..], b"00") || shape(&offset[1..], b"00:00"))
}

/// The cursor a page handed out for this sort. Another sort's cursor, a value that is not of the sort's type and an id
/// past `bigint` are none, so the query never sees them.
fn decode(text: &str, sort: &str, kind: &str) -> Option<Cursor> {
    let bytes = URL_SAFE_NO_PAD.decode(text).ok()?;
    let (of, value, id): (String, Option<String>, String) = serde_json::from_slice(&bytes).ok()?;
    if of != sort || !(1..=19).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let typed = value.as_deref().is_none_or(|value| {
        value.len() <= 64
            && if kind == "numeric" {
                decimal(value).is_ok()
            } else {
                is_timestamp(value)
            }
    });
    Some(Cursor {
        value,
        id: id.parse().ok()?,
    })
    .filter(|_| typed)
}

struct Query {
    chain: Option<&'static str>,
    timeframe: &'static str,
    sort: (&'static str, &'static str, &'static str),
    ascending: bool,
    limit: i64,
    cursor: Option<Cursor>,
    ranges: Vec<(&'static str, &'static str, String)>,
    protocols: Option<Vec<String>>,
    variants: Option<Vec<String>>,
    launchpads: Option<Vec<String>>,
    tags: Option<Vec<String>>,
    hooked: bool,
}

fn parse_query(raw: Option<&str>) -> Result<(Query, Value), Problem> {
    let mut input = Input::query(raw)?;
    input.choice("tab", &["all"], Some("all"));
    let chain = input.some_chain();
    let timeframe = input
        .choice("timeframe", &TIMEFRAMES, Some("1d"))
        .unwrap_or("1d");
    let sort = input
        .choice("sort", &SORTS.map(|(name, ..)| name), Some("tvl"))
        .unwrap_or("tvl");
    let ascending = input.choice("direction", &["asc", "desc"], Some("desc")) == Some("asc");
    let cursor = input.text("cursor", 0, 512, None);
    let limit = input.integer("limit", 1, 100, 25);
    let mut ranges = Vec::new();
    for (name, figure) in RANGES {
        for (end, compare) in [("min", ">="), ("max", "<=")] {
            if let Some(value) = input.bound(&format!("{end}{name}")) {
                ranges.push((figure, compare, value));
            }
        }
    }
    let protocols = input.list("protocols", Some(&PROTOCOLS));
    let variants = input.list("variants", None);
    let launchpads = input.list("launchpads", None);
    let tags = input.list("tags", Some(&TAGS));
    let hooked = input.choice("hasHook", &["true"], None).is_some();
    let parsed = input.finish()?;
    let sort = SORTS
        .into_iter()
        .find(|(name, ..)| *name == sort)
        .unwrap_or(SORTS[0]);
    let cursor = cursor
        .map(|text| decode(&text, sort.0, sort.2).ok_or_else(bad_cursor))
        .transpose()?;
    Ok((
        Query {
            chain,
            timeframe,
            sort,
            ascending,
            limit,
            cursor,
            ranges,
            protocols,
            variants,
            launchpads,
            tags,
            hooked,
        },
        parsed,
    ))
}

impl Query {
    /// True when the query narrows the list, so the stored total of the whole tab no longer answers it.
    fn filtered(&self) -> bool {
        !self.ranges.is_empty()
            || self.hooked
            || [
                &self.protocols,
                &self.variants,
                &self.launchpads,
                &self.tags,
            ]
            .iter()
            .any(|list| list.is_some())
    }

    /// The page by keyset: rows after the cursor in `(figure, pool_id)` order with missing figures last, and one row
    /// more than asked so the caller learns whether another page follows. Every value is a parameter.
    fn statement(&self) -> Statement {
        let mut params = vec![Param::from(self.timeframe)];
        let mut conditions: Vec<String> = Vec::new();
        let mut param = |value: Param| {
            params.push(value);
            format!("${}", params.len())
        };
        if let Some(chain) = self.chain {
            conditions.push(format!("ch.caip2 = {}::text", param(chain.into())));
        }
        for (figure, compare, value) in &self.ranges {
            let value = param(value.as_str().into());
            conditions.push(format!("{figure} {compare} {value}::text::numeric"));
        }
        for (column, list) in [
            ("pr.slug", &self.protocols),
            ("v.slug", &self.variants),
            ("l.slug", &self.launchpads),
        ] {
            if let Some(list) = list {
                let list = param(Param::Texts(list.clone()));
                conditions.push(format!("{column} = ANY({list}::text[])"));
            }
        }
        if let Some(tags) = self.tags.as_ref().filter(|tags| !tags.is_empty()) {
            let tags = param(Param::Texts(tags.clone()));
            conditions.push(format!("c.tags @> {tags}::text[]"));
        }
        if self.hooked {
            conditions.push("c.has_hook".to_owned());
        }
        let (_, figure, kind) = self.sort;
        if let Some(Cursor { value, id }) = &self.cursor {
            let after = format!("c.pool_id > {}::bigint", param(Param::Integer(*id)));
            conditions.push(match value {
                None => format!("({figure} IS NULL AND {after})"),
                Some(value) => {
                    let at = format!("{}::text::{kind}", param(value.as_str().into()));
                    let beyond = if self.ascending { '>' } else { '<' };
                    format!(
                        "({figure} {beyond} {at} OR ({figure} = {at} AND {after}) OR {figure} IS NULL)"
                    )
                }
            });
        }
        let limit = param(Param::Integer(self.limit + 1));
        let filter = if conditions.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conditions.join(" AND "))
        };
        let direction = if self.ascending { "ASC" } else { "DESC" };
        Statement::new(
            format!(
                "SELECT {COLUMNS}, ({figure})::text AS sort_value
FROM market.pool_cards c {JOINS}
  LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = $1::text
{filter}
ORDER BY {figure} {direction} NULLS LAST, c.pool_id
LIMIT {limit}::bigint"
            ),
            params,
        )
    }
}

#[derive(Deserialize)]
struct Row {
    #[serde(flatten)]
    card: Card,
    sort_value: Option<String>,
}

async fn list(state: &super::State, query: Query) -> Result<Value, ReadError> {
    let [rows, counts] = state
        .store
        .read([query.statement(), facets::counts(query.chain)])
        .await
        .map_err(|error| match error {
            // A cursor of the right shape can still be no value (a date that does not exist): the caller's, not ours.
            ReadError::RefusedValue if query.cursor.is_some() => bad_cursor().into(),
            error => error,
        })?;
    let mut rows: Vec<Row> = parse(&rows)?;
    let limit = usize::try_from(query.limit).map_err(|_| ReadError::InvalidOutput)?;
    let more = rows.len() > limit;
    rows.truncate(limit);
    let stale_after = state.settings.now().market.stale_after_seconds;
    let fresh = Freshness::new(unix_seconds()?, stale_after)?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        items.extend(row.card.wire(fresh)?);
    }
    let next = rows
        .last()
        .filter(|_| more)
        .map(|row| encode(query.sort.0, row.sort_value.as_deref(), row.card.pool_id));
    let total = if query.filtered() {
        None
    } else {
        parse::<facets::Counts>(&counts)?
            .first()
            .map(|counts| counts.total)
    };
    let as_of = match rows.iter().map(|row| row.card.as_of).min() {
        Some(oldest) => super::measurement::nonnegative_integer(oldest)?,
        None => fresh.now,
    };
    Ok(json!({
        "items": items,
        "nextCursor": next,
        "truncated": false,
        "total": total,
        "asOf": as_of,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let (query, input) = match parse_query(raw.as_deref()) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let input = json!({ "query": input });
    cached(&state.cache, &headers, POLICY, &input, list(&state, query)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cursor_is_read_back_only_for_the_sort_it_was_made_for() {
        let tvl = encode("tvl", Some("10.50"), 7);
        assert_eq!(
            decode(&tvl, "tvl", "numeric"),
            Some(Cursor {
                value: Some("10.50".to_owned()),
                id: 7
            })
        );
        assert_eq!(decode(&tvl, "volume", "numeric"), None);
        let wire = |text: &str| URL_SAFE_NO_PAD.encode(text);
        for bad in [
            "not-a-cursor".to_owned(),
            wire(r#"["tvl","abc","1"]"#),
            wire(r#"["tvl","1","9223372036854775808"]"#),
            wire(r#"["tvl","1",1]"#),
            wire(r#"["tvl","1","-1"]"#),
        ] {
            assert_eq!(decode(&bad, "tvl", "numeric"), None, "{bad}");
        }
        for (value, good) in [
            ("2026-11-04 10:00:00.123456+00", true),
            ("2026-11-04 10:00:00+05:30", true),
            ("2026-11-04 10:00:00", false),
            ("2026-11-04T10:00:00+00", false),
            ("2026-11-04 10:00:00.+00", false),
            ("é026-11-04 10:00:00+00", false),
        ] {
            assert_eq!(
                decode(&encode("age", Some(value), 1), "age", "timestamptz").is_some(),
                good,
                "{value}"
            );
        }
    }

    #[test]
    fn every_filter_is_a_parameter_and_narrows_the_total() {
        let (query, _) = parse_query(Some(
            "chain=base&minTvlUsd=5&protocols=uniswap&variants=v3&launchpads=pump&tags=new&hasHook=true",
        ))
        .unwrap();
        assert!(query.filtered());
        let statement = query.statement();
        assert_eq!(statement.params.len(), 8);
        for text in ["base'", "uniswap", "pump"] {
            assert!(!statement.sql.contains(text), "{text}");
        }
        assert!(
            !parse_query(Some("chain=base&sort=age"))
                .unwrap()
                .0
                .filtered()
        );
    }

    #[test]
    fn a_query_outside_the_contract_is_refused() {
        for raw in [
            "chain=base,bsc",
            "chain=eip155:1",
            "sort=unknown",
            "timeframe=2h",
            "tab=top",
            "hasHook=false",
            "protocols=unknown",
            "minTvlUsd=abc",
            "surprise=1",
        ] {
            assert!(parse_query(Some(raw)).is_err(), "{raw}");
        }
    }
}
