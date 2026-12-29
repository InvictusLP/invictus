//! Classifies private API response shapes without sending a request or acknowledging an update.

use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::Value;

use crate::update::safe_integer;

pub const MAX_STATUS_BYTES: usize = 4096;

#[derive(Debug, Eq, PartialEq)]
pub enum LinkReport {
    ReportedLinked,
    Invalid,
    Taken,
    Unavailable,
}

#[derive(Debug, Eq, PartialEq)]
pub enum StatusReport {
    Counts {
        unread_alerts: u64,
        active_rules: u64,
    },
    Unlinked,
    Unavailable,
}

/// An HTTP report alone is not proof that a link effect was committed.
pub fn link_report(status: StatusCode) -> LinkReport {
    match status {
        StatusCode::NO_CONTENT => LinkReport::ReportedLinked,
        StatusCode::NOT_FOUND => LinkReport::Invalid,
        StatusCode::CONFLICT => LinkReport::Taken,
        _ => LinkReport::Unavailable,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CountsWire {
    unread_alerts: Value,
    active_rules: Value,
}

fn counts(body: &[u8]) -> Option<StatusReport> {
    // Serde structs also accept a positional JSON array, unlike the wire contract.
    // Check the container before deriving fields, so duplicate names are rejected.
    if body.len() > MAX_STATUS_BYTES
        || body
            .iter()
            .copied()
            .find(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            != Some(b'{')
    {
        return None;
    }
    let wire: CountsWire = serde_json::from_slice(body).ok()?;
    let unread_alerts = safe_integer(&wire.unread_alerts)?.try_into().ok()?;
    let active_rules = safe_integer(&wire.active_rules)?.try_into().ok()?;
    Some(StatusReport::Counts {
        unread_alerts,
        active_rules,
    })
}

/// Only the 200 body is parsed; unknown shapes never count as an unlinked or empty account.
pub fn status_report(status: StatusCode, body: &[u8]) -> StatusReport {
    match status {
        StatusCode::NOT_FOUND => StatusReport::Unlinked,
        StatusCode::OK => counts(body).unwrap_or(StatusReport::Unavailable),
        _ => StatusReport::Unavailable,
    }
}
