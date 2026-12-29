//! Internal owned-open-positions read. Not a router, API DTO, authentication, or freshness claim.
use serde::Deserialize;
use sqlx::{Postgres, Row, Transaction};

const SQL: &str = include_str!("owned_open_positions.sql");

pub(crate) enum ReadPositions {
    Ready {
        rows: Vec<RecordedPosition>,
        next_internal_holding_id: Option<String>,
        next_wire_cursor: Option<String>,
    },
    ScopeMissing,
    InvalidCursor,
    InvalidLimit,
    Unavailable,
}

// Deliberately not serializable. Internal holding UUID and value_state from the
// incumbent worker are not an API capability or proof of present/finalized valuation.
#[expect(
    dead_code,
    reason = "Retain exact archived row shape; unverified source fields never reach JSON."
)]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RecordedPosition {
    pub(crate) holding_id: String,
    pub(crate) position_id: String,
    pub(crate) pool_id: String,
    pub(crate) base_token_id: String,
    pub(crate) quote_token_id: String,
    pub(crate) opened_at: String,
    pub(crate) capital_usd: Option<String>,
    pub(crate) caip2: String,
    pub(crate) protocol: String,
    pub(crate) variant: String,
    pub(crate) deployment: String,
    pub(crate) pool_ref_hex: String,
    pub(crate) position_ref_hex: String,
    pub(crate) range_lower: Option<i32>,
    pub(crate) range_upper: Option<i32>,
    pub(crate) pool_tick: i32,
    pub(crate) in_range: bool,
    pub(crate) wallet_vm: String,
    pub(crate) wallet_address_hex: String,
    pub(crate) wallet_label: Option<String>,
    pub(crate) wallet_kind: String,
    pub(crate) base_decimals: u8,
    pub(crate) quote_decimals: u8,
    pub(crate) base_units: String,
    pub(crate) quote_units: String,
    pub(crate) stored_value_usd: Option<String>,
    pub(crate) stored_value_state: RecordedState,
    pub(crate) valuation_written_at: String,
    pub(crate) source_block: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RecordedState {
    Exact,
    Stale,
    Unavailable,
}

/// The foreign owner must already have been refused by the existing strict account
/// gate. Caller owns the read-only RLS transaction and subsequent scope.finish().
/// Cursor must be the already decoded canonical internal ID, not an input account.
pub(crate) async fn read_open_positions(
    owner_tx: &mut Transaction<'_, Postgres>,
    cursor: Option<&str>,
    limit: i32,
) -> ReadPositions {
    let Ok(row) = sqlx::query(SQL)
        .bind(cursor)
        .bind(limit)
        .fetch_one(&mut **owner_tx)
        .await
    else {
        return ReadPositions::Unavailable;
    };
    match row.try_get::<&str, _>("status") {
        Ok("ready") => {
            let (Ok(raw), Ok(next_id), Ok(next_wire_cursor)) = (
                row.try_get::<&str, _>("raw_rows"),
                row.try_get::<Option<String>, _>("next_id"),
                row.try_get::<Option<String>, _>("next_wire_cursor"),
            ) else {
                return ReadPositions::Unavailable;
            };
            let Ok(rows) = serde_json::from_str::<Vec<RecordedPosition>>(raw) else {
                return ReadPositions::Unavailable;
            };
            if usize::try_from(limit).map_or(true, |size| rows.len() > size) {
                return ReadPositions::Unavailable;
            }
            ReadPositions::Ready {
                rows,
                next_internal_holding_id: next_id,
                next_wire_cursor,
            }
        }
        Ok("scope_missing") => ReadPositions::ScopeMissing,
        Ok("invalid_cursor") => ReadPositions::InvalidCursor,
        Ok("invalid_limit") => ReadPositions::InvalidLimit,
        _ => ReadPositions::Unavailable,
    }
}
