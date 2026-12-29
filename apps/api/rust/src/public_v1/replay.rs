//! `GET /v1/me/positions/{id}/replay`: a closed position replayed from what was stored at its close. A position with no
//! stored replay is a 404: nothing is made up for it.
use std::collections::HashMap;

use axum::{
    extract::{Path, State, rejection::PathRejection},
    http::HeaderMap,
    response::Response,
};
use invictus_carbon_events::Int;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    address, chain_id,
    document::{Decimal, List, Whole},
    http::Problem,
    input::Input,
    path::given,
    results::{POSITION_JOINS, stored},
    store::{Param, Statement, parse},
};

const EVENTS: usize = 32;

/// The bytes a position's id names.
#[derive(Debug, PartialEq, Eq)]
struct Named {
    chain: &'static str,
    protocol: String,
    variant: String,
    deployment: String,
    pool: Vec<u8>,
    position: Vec<u8>,
}

/// The inverse of a position's id: an EVM token number in decimal, or a Solana account in base58.
fn named(id: &str) -> Option<Named> {
    let parts: Vec<_> = id.split(':').collect();
    let [slug, protocol, variant, deployment, key, reference] = parts[..] else {
        return None;
    };
    let chain = chain_id(slug)?;
    let (pool, position) = if slug == "solana" {
        (address::account(key)?, address::account(reference)?)
    } else {
        let is_number =
            (1..=78).contains(&reference.len()) && reference.bytes().all(|b| b.is_ascii_digit());
        let number: Int = Some(reference)
            .filter(|_| is_number)
            .and_then(|text| text.parse().ok())?;
        (address::evm(key, &[20, 32])?, number.to_bytes_be().1)
    };
    Some(Named {
        chain,
        protocol: protocol.to_owned(),
        variant: variant.to_owned(),
        deployment: deployment.to_owned(),
        pool,
        position,
    })
}

pub(super) const MATCH_POSITION: &str =
    "ch.caip2 = $1::text AND pr.slug = $2::text AND v.slug = $3::text AND d.slug = $4::text
  AND p.pool_ref = $5::bytea AND pos.position_ref = $6::bytea";
pub(super) fn parameters(id: &str) -> Option<Vec<Param>> {
    let named = named(id)?;
    Some(vec![
        named.chain.into(),
        named.protocol.as_str().into(),
        named.variant.as_str().into(),
        named.deployment.as_str().into(),
        Param::Bytes(Some(named.pool)),
        Param::Bytes(Some(named.position)),
    ])
}

pub(super) fn parse_id(
    path: Result<Path<HashMap<String, String>>, PathRejection>,
) -> Result<String, Problem> {
    let mut input = Input::path(given(path)?);
    let id = input.required_text("id", 1, 200);
    input.finish()?;
    id.ok_or_else(|| Problem::invalid(Vec::new()))
}

/// The account's latest closed holding of the position, with its stored replay.
fn replay() -> String {
    format!(
        "SELECT h.id, r.prices::text[] AS prices, r.lead, r.candles, r.pnl_usd::text[] AS pnl, r.range_low::text AS low,
  r.range_high::text AS high, extract(epoch FROM r.as_of)::bigint AS at
FROM portfolio.holdings h {POSITION_JOINS}
JOIN portfolio.replays r ON r.holding_id = h.id
WHERE h.status = 'closed' AND {MATCH_POSITION}
ORDER BY h.closed_at DESC, h.id DESC LIMIT 1"
    )
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candle {
    at: Whole,
    open: Decimal,
    high: Decimal,
    low: Decimal,
    close: Decimal,
}

/// A stored document is always an object, so the candles are held in one.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Candles {
    candles: List<Candle, 0, 96>,
}

#[derive(Deserialize)]
struct Row {
    prices: List<Decimal, 2, 96>,
    lead: usize,
    candles: Option<Value>,
    pnl: Option<Vec<Option<String>>>,
    low: Option<String>,
    high: Option<String>,
    at: Option<u64>,
}

/// What the position added or claimed. Only an exactly valued row is an event.
#[derive(Deserialize)]
struct Event {
    kind: String,
    at: u64,
    usd: String,
}

async fn read(state: super::State, caller: Caller, id: String) -> Result<Value, ReadError> {
    let missing = || Problem::not_found("No such closed position");
    let params = parameters(&id).ok_or_else(missing)?;
    let events = format!(
        "SELECT kind, extract(epoch FROM occurred_at)::bigint AS at, abs(value_usd)::text AS usd FROM portfolio.ledger
         WHERE holding_id = (SELECT id FROM ({}) replay) AND kind IN ('add', 'claim') AND value_state = 'exact'
         ORDER BY occurred_at, portfolio.ledger.id LIMIT 200",
        replay()
    );
    let statements = [
        Statement::new(replay(), params.clone()),
        Statement::new(events, params),
    ];
    let [rows, events] = state.store.read_as(&caller, statements).await?;
    let row = parse::<Row>(&rows)?.pop().ok_or_else(missing)?;
    let candles = row.candles.ok_or_else(missing)?;
    // A stored replay that does not hold is a defect, not a missing one.
    let Candles { candles } = serde_json::from_value(candles).map_err(|_| ReadError::Unstated)?;
    let (Some(pnl), Some(low), Some(high), Some(at)) = (row.pnl, row.low, row.high, row.at) else {
        return Err(missing().into());
    };
    if candles.0.len() < 2 || pnl.len() != candles.0.len() {
        return Err(missing().into());
    }
    let reason = "the result is not valued at this candle";
    let pnl = pnl
        .iter()
        .enumerate()
        .map(|(index, value)| {
            // Null before the position was opened, measured after.
            (index >= row.lead)
                .then(|| stored(value.as_deref(), at, reason))
                .transpose()
        })
        .collect::<Result<Vec<_>, _>>()?;
    let events: Vec<_> = parse::<Event>(&events)?
        .iter()
        .filter_map(|event| {
            // The last candle that began at or before the event.
            let candle = candles
                .0
                .iter()
                .rposition(|candle| candle.at.0 <= event.at)?;
            Some(json!({"candle": candle, "kind": event.kind, "usd": event.usd}))
        })
        .take(EVENTS)
        .collect();
    Ok(json!({
        "id": id,
        "prices": row.prices,
        "lead": row.lead,
        "rangeLow": low,
        "rangeHigh": high,
        "candles": candles,
        "pnlUsd": pnl,
        "events": events,
        "asOf": at,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    account::answer(
        state,
        &headers,
        "getPositionReplay",
        || parse_id(path),
        read,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_names_the_stored_bytes_or_nothing() {
        let pool = format!("0x{}", "ab".repeat(20));
        let position = |reference: &str| {
            named(&format!("base:uniswap:v3:base:{pool}:{reference}")).map(|named| named.position)
        };
        assert_eq!(position("0"), Some(vec![0]));
        assert_eq!(position("256"), Some(vec![1, 0]));
        assert_eq!(position("007"), Some(vec![7]));
        for bad in ["", "-1", "0x1", "1:2", &"9".repeat(79)] {
            assert_eq!(position(bad), None, "{bad}");
        }
        assert_eq!(named("eip155:uniswap:v3:base:0x1:1"), None);
        assert_eq!(named(&format!("base:u:v:d:{}:1", "ab".repeat(20))), None);
    }
}
