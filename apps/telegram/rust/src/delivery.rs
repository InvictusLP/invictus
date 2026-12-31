//! Decode a complete pending-delivery page without publishing or acknowledging anything.

use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, value::RawValue};
use std::collections::HashSet;

use crate::update::safe_integer;

// 50 deliveries at the maximum escaped JSON string sizes fit within this budget.
pub const PAGE_BYTES: usize = 1_500_000;
const MAX_DELIVERIES: usize = 50;

#[derive(Debug, Eq, PartialEq)]
pub struct DeliveryUnavailable;

#[derive(Clone, Copy, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryKind {
    Alert,
    Operation,
}

pub struct Delivery {
    id: String,
    telegram_user: String,
    kind: DeliveryKind,
    text: String,
    href: Option<String>,
    pub notification_id: Option<String>,
    pub rule_id: Option<String>,
    pub digest: Option<bool>,
    pub alert_kind: Option<String>,
    created_at: u64,
}

impl Delivery {
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn telegram_user(&self) -> &str {
        &self.telegram_user
    }
    pub fn kind(&self) -> DeliveryKind {
        self.kind
    }
    pub fn text(&self) -> &str {
        &self.text
    }
    pub fn href(&self) -> Option<&str> {
        self.href.as_deref()
    }
    pub fn created_at(&self) -> u64 {
        self.created_at
    }
}

pub struct DeliveryPage {
    items: Vec<Delivery>,
    next_cursor: Option<String>,
}

impl DeliveryPage {
    pub fn items(&self) -> &[Delivery] {
        &self.items
    }
    pub fn next_cursor(&self) -> Option<&str> {
        self.next_cursor.as_deref()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PageWire {
    items: Vec<Box<RawValue>>,
    next_cursor: NullableString,
}

/// Wrapper requires the key even though its value can be null.
#[derive(Deserialize)]
struct NullableString(Option<String>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DeliveryWire {
    id: String,
    telegram_user: String,
    kind: DeliveryKind,
    text: String,
    href: NullableString,
    pub notification_id: Option<String>,
    pub rule_id: Option<String>,
    pub digest: Option<bool>,
    pub alert_kind: Option<String>,
    created_at: Value,
}

fn text_length(value: &str, max: usize) -> bool {
    !value.is_empty() && value.chars().take(max + 1).count() <= max
}

fn valid_ref(value: &str) -> bool {
    // A downstream web origin should not resolve a network-path reference or normalize slashes.
    value.starts_with('/')
        && !value.starts_with("//")
        && text_length(value, 300)
        && !value.chars().any(|c| c.is_control() || c == '\\')
}

fn item(value: &RawValue) -> Option<Delivery> {
    if !value.get().starts_with('{') {
        return None;
    }
    let wire: DeliveryWire = serde_json::from_str(value.get()).ok()?;
    if wire
        .notification_id
        .iter()
        .chain(&wire.rule_id)
        .any(|id| !crate::admission::safe_id(id))
        || wire
            .alert_kind
            .as_ref()
            .is_some_and(|kind| !text_length(kind, 64))
    {
        return None;
    }
    if !(8..=64).contains(&wire.id.len())
        || !wire
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        || !(1..=20).contains(&wire.telegram_user.len())
        || !wire.telegram_user.bytes().all(|b| b.is_ascii_digit())
        || !text_length(&wire.text, 4096)
        || wire.href.0.as_ref().is_some_and(|value| !valid_ref(value))
    {
        return None;
    }
    Some(Delivery {
        id: wire.id,
        telegram_user: wire.telegram_user,
        kind: wire.kind,
        text: wire.text,
        href: wire.href.0,
        notification_id: wire.notification_id,
        rule_id: wire.rule_id,
        digest: wire.digest,
        alert_kind: wire.alert_kind,
        created_at: safe_integer(&wire.created_at)?.try_into().ok()?,
    })
}

fn parse(body: &[u8]) -> Option<DeliveryPage> {
    if body.len() > PAGE_BYTES
        || body
            .iter()
            .copied()
            .find(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            != Some(b'{')
    {
        return None;
    }
    let wire: PageWire = serde_json::from_slice(body).ok()?;
    if wire.items.len() > MAX_DELIVERIES
        || wire
            .next_cursor
            .0
            .as_ref()
            .is_some_and(|cursor| !text_length(cursor, 64))
    {
        return None;
    }
    let items: Vec<_> = wire
        .items
        .iter()
        .map(|value| item(value))
        .collect::<Option<_>>()?;
    let mut ids = HashSet::new();
    if items.iter().any(|delivery| !ids.insert(delivery.id())) {
        return None;
    }
    Some(DeliveryPage {
        items,
        next_cursor: wire.next_cursor.0,
    })
}

pub fn delivery_page(status: StatusCode, body: &[u8]) -> Result<DeliveryPage, DeliveryUnavailable> {
    if status != StatusCode::OK {
        return Err(DeliveryUnavailable);
    }
    parse(body).ok_or(DeliveryUnavailable)
}
