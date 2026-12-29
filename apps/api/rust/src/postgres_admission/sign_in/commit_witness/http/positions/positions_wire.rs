//! Pure wire projection of an unmounted Positions read. Base / Uniswap v3 only.
use std::collections::BTreeSet;

use serde::Serialize;

use super::owned_open_positions::{ReadPositions, RecordedPosition};

const UINT256_MAX: &str =
    "115792089237316195423570985008687907853269984665640564039457584007913129639935";
const EXACT_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum WireError {
    NotReady,
    Identity,
    Metadata,
    Amount,
    Time,
    Cursor,
    Range,
}

/// Build only from the token registry read in the same scoped database snapshot.
/// The current raw reader has ids/decimals, not the token presentation fields.
#[derive(Clone, Serialize)]
pub(crate) struct TokenRef {
    pub(crate) chain: &'static str,
    pub(crate) address: String,
    pub(crate) symbol: String,
    pub(crate) name: String,
    pub(crate) logo: Option<String>,
    pub(crate) decimals: u8,
}

pub(crate) struct PoolMetadata {
    pub(crate) pool_id: String,
    pub(crate) base_token_id: String,
    pub(crate) quote_token_id: String,
    pub(crate) base: TokenRef,
    pub(crate) quote: TokenRef,
    pub(crate) tick_spacing: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    positions: Vec<Position>,
    next_cursor: Option<String>,
    as_of: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Position {
    id: String,
    pool: Pool,
    wallet: String,
    opened_at: u64,
    state: RangeState,
    price: Unavailable,
    range_low: Unavailable,
    range_high: Unavailable,
    value_usd: Unavailable,
    change_percent: Unavailable,
    deposit_usd: Unavailable,
    amounts: Pair,
    unclaimed_usd: Unavailable,
    unclaimed: Unavailable,
    apr_percent: Unavailable,
    liquidity: Liquidity,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Pool {
    identity: PoolIdentity,
    base: TokenRef,
    quote: TokenRef,
    fee_percent: Unavailable,
    spacing: Spacing,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PoolIdentity {
    chain: &'static str,
    protocol: &'static str,
    variant: &'static str,
    deployment: String,
    pool_key: PoolKey,
}

#[derive(Serialize)]
struct PoolKey {
    kind: &'static str,
    value: String,
}

#[derive(Serialize)]
struct Spacing {
    kind: &'static str,
    value: u32,
}

#[derive(Serialize)]
struct Pair {
    base: String,
    quote: String,
}

#[derive(Serialize)]
#[serde(rename_all = "kebab-case")]
enum RangeState {
    #[serde(rename = "in-range")]
    Inside,
    NearEdge,
    #[serde(rename = "out-of-range")]
    Outside,
}

#[derive(Serialize)]
struct Unavailable {
    status: &'static str,
    reason: &'static str,
}

#[derive(Serialize)]
struct Liquidity {
    grid: &'static str,
    strategy: Option<()>,
    bars: [(); 0],
}

const fn unavailable(reason: &'static str) -> Unavailable {
    Unavailable {
        status: "unavailable",
        reason,
    }
}

fn lowercase_hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn nonzero_address(hex: &str) -> bool {
    lowercase_hex(hex, 40) && hex.bytes().any(|b| b != b'0')
}

fn bounded_label(value: &str, max_chars: usize) -> bool {
    !value.trim().is_empty() && value.encode_utf16().count() <= max_chars
}

fn valid_token(token: &TokenRef, decimals: u8) -> bool {
    token.chain == "base"
        && token
            .address
            .strip_prefix("0x")
            .is_some_and(nonzero_address)
        && token.decimals == decimals
        && decimals <= 36
        && bounded_label(&token.name, 128)
        && bounded_label(&token.symbol, 64)
        && token.logo.as_deref().is_none_or(|id| lowercase_hex(id, 64))
}

fn units(raw: String) -> Result<String, WireError> {
    if raw.is_empty()
        || !raw.bytes().all(|b| b.is_ascii_digit())
        || (raw.len() > 1 && raw.starts_with('0'))
        || raw.len() > UINT256_MAX.len()
        || (raw.len() == UINT256_MAX.len() && raw.as_str() > UINT256_MAX)
    {
        return Err(WireError::Amount);
    }
    Ok(raw)
}

// PostgreSQL extract(epoch) returns text; only the actual observed seconds are
// carried. No guessed now, zero fallback or floating-point date expansion.
fn epoch(raw: &str) -> Result<(u64, u32), WireError> {
    let (whole, fractional) = raw
        .split_once('.')
        .map_or((raw, None), |(a, b)| (a, Some(b)));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || fractional
            .is_some_and(|v| v.is_empty() || v.len() > 6 || !v.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(WireError::Time);
    }
    let seconds = whole
        .parse::<u64>()
        .ok()
        .filter(|&x| x <= EXACT_JS_INTEGER)
        .ok_or(WireError::Time)?;
    let micros = match fractional {
        None => 0,
        Some(value) => {
            value.parse::<u32>().map_err(|_| WireError::Time)? * 10_u32.pow(6 - value.len() as u32)
        }
    };
    Ok((seconds, micros))
}

fn range(row: &RecordedPosition, near_edge_percent: u8) -> Result<RangeState, WireError> {
    let (Some(low), Some(high)) = (row.range_lower, row.range_upper) else {
        return Err(WireError::Range);
    };
    let (lo, hi, tick) = (i64::from(low), i64::from(high), i64::from(row.pool_tick));
    if hi <= lo || row.in_range != (tick >= lo && tick < hi) || near_edge_percent > 100 {
        return Err(WireError::Range);
    }
    if !row.in_range {
        return Ok(RangeState::Outside);
    }
    let edge = (tick - lo).min(hi - tick);
    Ok(if edge * 100 <= (hi - lo) * i64::from(near_edge_percent) {
        RangeState::NearEdge
    } else {
        RangeState::Inside
    })
}

fn position_id(row: &RecordedPosition) -> Result<String, WireError> {
    if row.caip2 != "eip155:8453"
        || row.protocol != "uniswap"
        || row.variant != "v3"
        || row.wallet_vm != "evm"
        || !nonzero_address(&row.wallet_address_hex)
        || !nonzero_address(&row.pool_ref_hex)
        || row.deployment.is_empty()
        || row.deployment.len() > 64
        || !row
            .deployment
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
        || !row.deployment.as_bytes()[0].is_ascii_alphanumeric()
    {
        return Err(WireError::Identity);
    }
    // No bigint dependency in this locked scratch. Refuse unsupported >128-bit ids
    // instead of truncating. Uint256 token amounts below have no such restriction.
    let len = row.position_ref_hex.len();
    if len == 0 || len > 32 || !len.is_multiple_of(2) || !lowercase_hex(&row.position_ref_hex, len)
    {
        return Err(WireError::Identity);
    }
    let nft = u128::from_str_radix(&row.position_ref_hex, 16).map_err(|_| WireError::Identity)?;
    Ok(format!(
        "base:uniswap:v3:{}:0x{}:{nft}",
        row.deployment, row.pool_ref_hex
    ))
}

/// Only called after the existing owner witness and coherent read. The clock and
/// metadata must come from that same snapshot. The present worker's write time
/// and stored value/state are not independently verified monetary observations.
pub(crate) fn project_positions(
    result: ReadPositions,
    metadata: &[PoolMetadata],
    snapshot_at: u64,
    near_edge_percent: u8,
) -> Result<Page, WireError> {
    let ReadPositions::Ready {
        rows,
        next_internal_holding_id,
        next_wire_cursor,
    } = result
    else {
        return Err(WireError::NotReady);
    };
    if snapshot_at > EXACT_JS_INTEGER || rows.len() > 100 || metadata.len() > 100 {
        return Err(WireError::Time);
    }
    if near_edge_percent > 100 {
        return Err(WireError::Range);
    }
    // The SQL uses the same terminating holding UUID for both encodings; do not
    // synthesize a next page or expose a raw UUID if only one is present.
    let next_cursor = match (next_internal_holding_id, next_wire_cursor) {
        (None, None) => None,
        (Some(id), Some(cursor))
            if rows.last().is_some_and(|last| last.holding_id == id)
                && cursor.len() == 22
                && cursor
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                && cursor
                    .as_bytes()
                    .last()
                    .is_some_and(|b| b"AQgw".contains(b)) =>
        {
            Some(cursor)
        }
        _ => return Err(WireError::Cursor),
    };

    let mut seen = BTreeSet::new();
    let mut as_of = snapshot_at;
    let mut positions = Vec::with_capacity(rows.len());
    for row in rows {
        let id = position_id(&row)?;
        if !seen.insert(id.clone()) {
            return Err(WireError::Identity);
        }
        let mut pool = metadata.iter().filter(|m| m.pool_id == row.pool_id);
        let m = pool.next().ok_or(WireError::Metadata)?;
        if pool.next().is_some()
            || m.tick_spacing == 0
            || m.base_token_id != row.base_token_id
            || m.quote_token_id != row.quote_token_id
            || m.base_token_id == m.quote_token_id
            || m.base.address == m.quote.address
            || !valid_token(&m.base, row.base_decimals)
            || !valid_token(&m.quote, row.quote_decimals)
        {
            return Err(WireError::Metadata);
        }
        let wallet = row
            .wallet_label
            .as_deref()
            .filter(|v| bounded_label(v, 40))
            .ok_or(WireError::Metadata)?
            .to_owned();
        let opened = epoch(&row.opened_at)?;
        let written = epoch(&row.valuation_written_at)?;
        if opened > written || written > (snapshot_at, 0) {
            return Err(WireError::Time);
        }
        as_of = as_of.min(written.0);
        let state = range(&row, near_edge_percent)?;
        positions.push(Position {
            id,
            pool: Pool {
                identity: PoolIdentity {
                    chain: "base",
                    protocol: "uniswap",
                    variant: "v3",
                    deployment: row.deployment,
                    pool_key: PoolKey {
                        kind: "address",
                        value: format!("0x{}", row.pool_ref_hex),
                    },
                },
                base: m.base.clone(),
                quote: m.quote.clone(),
                fee_percent: unavailable("The pool fee is not verified."),
                spacing: Spacing {
                    kind: "tick-spacing",
                    value: m.tick_spacing,
                },
            },
            wallet,
            opened_at: opened.0,
            state,
            price: unavailable("The base token price is not verified."),
            range_low: unavailable("The range has no verified USD price."),
            range_high: unavailable("The range has no verified USD price."),
            value_usd: unavailable("The recorded valuation has no verified source."),
            change_percent: unavailable("The value or deposit is not verified."),
            deposit_usd: unavailable("The deposit is not verified."),
            amounts: Pair {
                base: units(row.base_units)?,
                quote: units(row.quote_units)?,
            },
            unclaimed_usd: unavailable("unclaimed fees are not read yet"),
            unclaimed: unavailable("unclaimed fees are not read yet"),
            apr_percent: unavailable("The position has no verified fee history."),
            liquidity: Liquidity {
                grid: "ticks",
                strategy: None,
                bars: [],
            },
        });
    }
    Ok(Page {
        positions,
        next_cursor,
        as_of,
    })
}

#[cfg(test)]
mod contract;
