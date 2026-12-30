//! `GET /v1/pools/{pool}`: one pool from the stored cards, windows, state and checks. Every figure is as old as its row
//! and `unavailable` with a reason when it is missing.
//!
//! Live viewers renew attention through the WebSocket subscription.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use axum::{
    extract::{Path, State, rejection::PathRejection},
    http::HeaderMap,
    response::Response,
};
use invictus_protocols::{Int, product::reserve_price, tick::sqrt_price_to_price};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{
    ReadError, candles,
    card::{COLUMNS, Card, JOINS, StoredPrice, figure},
    http::{Policy, Problem},
    measurement::{Freshness, Measured, bounded_text, nonnegative_integer, unavailable},
    path::{self, StoredPool},
    ratio,
    settings::Market,
    store::{Param, Statement, parse},
    token::{Locked, Risk, security},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getPool",
    max_age: 5,
    stale: 30,
};
const SIBLINGS: i64 = 12;
const ACTIONS: [&str; 7] = [
    "deposit",
    "add",
    "remove",
    "claim-fees",
    "rebalance",
    "swap",
    "limit-order",
];
const TRUST: [&str; 4] = ["trusted", "community_verified", "unknown", "suspect"];
const WINDOW: &str =
    "LEFT JOIN market.pool_windows w ON w.pool_id = c.pool_id AND w.timeframe = '1d'";
const READ: &str = "
       c.liquidity, c.base_token_id = p.token0_id AS base_is_token0, p.curve,
       ps.sqrt_price::text AS sqrt_price, ps.reserve0::text AS reserve0, ps.reserve1::text AS reserve1,
       extract(epoch FROM ps.block_time)::bigint AS state_at,
       pa.reason AS orientation_reason, pa.confidence AS orientation_confidence,
       bt.trust_tier AS base_trust, qt.trust_tier AS quote_trust,
       qp.price_usd::text AS quote_price, qp.state AS quote_price_state, qp.reason AS quote_price_reason,
       extract(epoch FROM qp.observed_at)::bigint AS quote_price_at,
       n.total_supply::text AS total_supply,
       CASE WHEN n.review_id=bp.review_id AND n.total_supply=bp.total_supply
         THEN n.circulating::text END AS circulating_supply,
       extract(epoch FROM n.observed_at)::bigint AS supply_at,
       floor(extract(epoch FROM n.valid_until))::bigint AS supply_until,
       lk.source AS locked_source, lk.locked_liquidity_pct::text AS locked_pct,
       extract(epoch FROM coalesce(lk.observed_at,
         CASE WHEN NOT (lk.findings @> '{\"transient\": true}') THEN lk.checked_at END))::bigint AS locked_at,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('source', r.source, 'buy_tax_bps', r.buy_tax_bps,
                 'sell_tax_bps', r.sell_tax_bps, 'findings', r.findings,
                 'at', extract(epoch FROM r.checked_at)::bigint) ORDER BY r.source)
         FROM asset.risks r WHERE r.token_id = c.base_token_id), '[]'::jsonb) AS risks";
const READ_JOINS: &str = "
JOIN market.pairs pa ON pa.pair_id = p.pair_id
LEFT JOIN market.pool_state ps ON ps.pool_id = c.pool_id
LEFT JOIN asset.prices qp ON qp.token_id = c.quote_token_id
LEFT JOIN asset.prices bp ON bp.token_id = c.base_token_id
LEFT JOIN LATERAL (SELECT observed_at, valid_until, total_supply, circulating, review_id FROM asset.supply_snapshots
  WHERE token_id = c.base_token_id ORDER BY observed_at DESC LIMIT 1) n ON true
LEFT JOIN market.pool_risks lk ON lk.pool_id = c.pool_id
WHERE c.pool_id = $1::bigint";
const READ_SIBLINGS: &str = "
WHERE (c.base_token_id, c.chain_no) =
      (SELECT base_token_id, chain_no FROM market.pool_cards WHERE pool_id = $1::bigint)
  AND c.pool_id <> $1::bigint
ORDER BY c.tvl_usd DESC NULLS LAST, c.pool_id
LIMIT $2::bigint";
const FLAGS: &str = "
SELECT action, enabled FROM execution.action_flags
WHERE deployment_id = (SELECT deployment_id FROM market.pools WHERE pool_id = $1::bigint)";
const COVERED: &str =
    "SELECT DISTINCT resolution FROM market.candle_coverage WHERE pool_id = $1::bigint";

#[derive(Deserialize)]
struct Row {
    #[serde(flatten)]
    card: Card,
    liquidity: String,
    #[serde(flatten)]
    spot: Spot,
    orientation_reason: String,
    orientation_confidence: String,
    base_trust: String,
    quote_trust: String,
    #[serde(flatten)]
    quote: StoredPrice,
    total_supply: Option<String>,
    circulating_supply: Option<String>,
    supply_at: Option<i64>,
    supply_until: Option<i64>,
    locked_source: Option<String>,
    locked_pct: Option<String>,
    locked_at: Option<i64>,
    risks: Vec<Risk>,
}

#[derive(Deserialize)]
struct Flag {
    action: String,
    enabled: bool,
}

#[derive(Deserialize)]
struct Covered {
    resolution: String,
}

/// One base token in the quote token from the stored state: a tick pool from its square-root price, a reserve pool from
/// its reserves. Any other family, a pool without its state, or one with an empty side has no price here.
#[derive(Deserialize)]
pub(super) struct Spot {
    pub(super) base_is_token0: bool,
    curve: Option<String>,
    sqrt_price: Option<String>,
    reserve0: Option<String>,
    reserve1: Option<String>,
    state_at: Option<i64>,
}
pub(super) fn pool_price(
    row: &Spot,
    family: &str,
    base: Option<u8>,
    quote: Option<u8>,
    fresh: Freshness,
) -> Result<Measured<invictus_protocols::Ratio>, ReadError> {
    let (Some(base), Some(quote), Some(at)) = (base, quote, row.state_at) else {
        return unavailable("the pool state or a token decimals is not stored yet");
    };
    let (decimals0, decimals1) = if row.base_is_token0 {
        (base, quote)
    } else {
        (quote, base)
    };
    if row.curve.as_deref() == Some("stable") {
        return unavailable(
            "a stable-curve pool's price is not its reserves' ratio, and is not read yet",
        );
    }
    let positive = |text: &Option<String>| -> Result<Option<Int>, ReadError> {
        let value = text.as_deref().map(ratio::units).transpose()?;
        Ok(value.filter(|value| *value > Int::ZERO))
    };
    let price = match family {
        "tick" => {
            positive(&row.sqrt_price)?.map(|root| sqrt_price_to_price(root, decimals0, decimals1))
        }
        "reserve" => positive(&row.reserve0)?
            .zip(positive(&row.reserve1)?)
            .map(|(reserve0, reserve1)| reserve_price(reserve0, reserve1, decimals0, decimals1)),
        _ => None,
    };
    let Some(price) = price else {
        return unavailable("this pool has no price from its state yet");
    };
    let price = price.map_err(|_| ReadError::InvalidOutput)?;
    let price = if row.base_is_token0 {
        price
    } else {
        ratio::inverse(&price)?
    };
    fresh.seen(price, at, false)
}

/// The intervals the pool's coverage offers; seconds come from the minute coverage and only on a tick pool. A pool
/// nothing is covered for yet still answers every interval, each bucket a gap.
fn intervals(family: &str, covered: &BTreeSet<String>) -> Vec<&'static str> {
    let offered: Vec<_> = candles::INTERVALS
        .into_iter()
        .filter(|&(name, length)| {
            (length >= 60 || family == "tick") && covered.contains(candles::source(name, length))
        })
        .map(|(name, _)| name)
        .collect();
    if offered.is_empty() {
        candles::INTERVALS.map(|(name, _)| name).to_vec()
    } else {
        offered
    }
}

/// An action is offered when its flag for the deployment is on; any other state refuses it, with the reason.
fn actions(flags: &BTreeMap<String, bool>) -> Map<String, Value> {
    ACTIONS
        .into_iter()
        .map(|action| {
            let gate = match flags.get(action) {
                Some(true) => json!({"enabled": true}),
                Some(false) => {
                    json!({"enabled": false, "reason": "turned off for this deployment"})
                }
                None => {
                    json!({"enabled": false, "reason": "not turned on for this deployment yet"})
                }
            };
            (action.to_owned(), gate)
        })
        .collect()
}

/// A stored amount in base units, absent with its reason.
fn held(
    value: Option<&str>,
    at: Option<i64>,
    reason: &str,
    fresh: Freshness,
) -> Result<Measured<String>, ReadError> {
    let value = value
        .map(|text| ratio::units(text).map(|_| text.to_owned()))
        .transpose()?;
    figure(value, at, reason, fresh)
}

/// The page, or `None` for a pool whose tokens lack a symbol, a name or decimals.
fn page(
    row: &Row,
    siblings: &[Card],
    flags: &BTreeMap<String, bool>,
    covered: &BTreeSet<String>,
    market: &Market,
    now: i64,
) -> Result<Option<Value>, ReadError> {
    let fresh = Freshness::new(now, market.stale_after_seconds)?;
    let checked = Freshness::new(now, market.security_stale_after_seconds)?;
    let Some(pool) = row.card.wire(fresh)? else {
        return Ok(None);
    };
    if !matches!(row.liquidity.as_str(), "active" | "none")
        || ![&row.base_trust, &row.quote_trust]
            .iter()
            .all(|tier| TRUST.contains(&tier.as_str()))
    {
        return Err(ReadError::InvalidOutput);
    }
    let orientation = format!(
        "{}, {} confidence",
        row.orientation_reason.replace('_', " "),
        row.orientation_confidence
    );
    bounded_text(&orientation, 160)?;
    let (base, quote) = if row.spot.base_is_token0 {
        (&row.spot.reserve0, &row.spot.reserve1)
    } else {
        (&row.spot.reserve1, &row.spot.reserve0)
    };
    let reserve = |value: &Option<String>| {
        let reason = "the pool state is not stored yet";
        held(value.as_deref(), row.spot.state_at, reason, fresh)
    };
    // Supply is sampled on its own slow schedule, so its sample says how long it holds, as it does for the FDV.
    let sampled = Freshness::new(now, u64::MAX)?;
    let expired = row.supply_until.is_none_or(|until| until <= now);
    let supply = |value: &Option<String>, reason| match (value, row.supply_at) {
        (Some(value), Some(at)) => {
            ratio::units(value)?;
            sampled.seen(value.clone(), at, expired)
        }
        _ => unavailable(reason),
    };
    // The circulating supply waits for the review of the token's exclusions, as the card's figures do.
    let circulating = if row.card.is_reviewed() {
        &row.circulating_supply
    } else {
        &None
    };
    let locked = match (&row.locked_source, &row.locked_pct, row.locked_at) {
        (Some(source), Some(percent), Some(at)) => Locked::new(source, percent, at)?,
        _ => None,
    };
    let siblings = siblings
        .iter()
        .filter_map(|card| card.wire(fresh).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(json!({
        "poolPrice": pool_price(&row.spot,&row.card.family,row.card.base_decimals,row.card.quote_decimals, fresh)?.map(|price|ratio::write(&price,market.depth_places))?,
        "quotePriceUsd": row.quote.figure(fresh)?,
        "reserves": {"base": reserve(base)?, "quote": reserve(quote)?},
        "supply": {
            "total": supply(&row.total_supply, "the supply is not read yet")?,
            "circulating": supply(circulating, "circulating supply is not reviewed yet")?,
        },
        "liquidity": row.liquidity,
        "orientation": {"reason": orientation},
        "trust": {"base": row.base_trust, "quote": row.quote_trust},
        "security": security(&row.risks, locked.as_ref(), checked)?,
        "intervals": intervals(&row.card.family, covered),
        "actions": actions(flags),
        "siblings": siblings,
        "sources": pool["sources"]["figures"],
        "asOf": nonnegative_integer(row.card.as_of)?,
        "pool": pool,
    })))
}

async fn read(state: super::State, pool: StoredPool) -> Result<Value, ReadError> {
    let id = || Param::Integer(pool.pool_id);
    let cards = format!("FROM market.pool_cards c {JOINS} {WINDOW}");
    let [rows, siblings, flags, covered] = state
        .store
        .read([
            Statement::new(
                format!("SELECT {COLUMNS}, {READ} {cards} {READ_JOINS}"),
                vec![id()],
            ),
            Statement::new(
                format!("SELECT {COLUMNS} {cards} {READ_SIBLINGS}"),
                vec![id(), Param::Integer(SIBLINGS)],
            ),
            Statement::new(FLAGS, vec![id()]),
            Statement::policed(COVERED, vec![id()]),
        ])
        .await?;
    let missing = || Problem::not_found("No such pool");
    let row = parse::<Row>(&rows)?.pop().ok_or_else(missing)?;
    let flags = parse::<Flag>(&flags)?
        .into_iter()
        .map(|flag| (flag.action, flag.enabled))
        .collect();
    let covered = parse::<Covered>(&covered)?
        .into_iter()
        .map(|row| row.resolution)
        .collect();
    let settings = state.settings.now();
    let page = page(
        &row,
        &parse(&siblings)?,
        &flags,
        &covered,
        &settings.market,
        unix_seconds()?,
    )?;
    Ok(page.ok_or_else(missing)?)
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    path::answer(state, path, &headers, POLICY, read).await
}
