//! `GET /v1/me/profile`, `GET /v1/me/handles/check` and `GET /v1/me/sessions`: an account's name, what a claim of one
//! would meet now, and the devices it is signed in on.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    http::Problem,
    input::Input,
    store::{Param, Statement, parse},
    unix_seconds,
};

const COOLDOWN: i64 = 30 * 86_400;
const OWN: &str = "
SELECT username, extract(epoch FROM username_set_at)::bigint AS set, referral_code AS code
FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
/// A name kept for INVICTUS, then one another account holds.
const HELD: &str = "
SELECT EXISTS (SELECT 1 FROM users.reserved_handles WHERE name = lower($2::text) AND kind IN ($1::text, 'both')) AS reserved,
  users.handle_taken($1::text, $2::text) AS taken";
const SESSIONS: &str = "
SELECT public_id AS id, coalesce(device, '') AS device, region, extract(epoch FROM created_at)::bigint AS created,
  extract(epoch FROM last_active_at)::bigint AS seen, token_hash = decode($1::text, 'hex') AS current
FROM users.sessions
WHERE revoked_at IS NULL
  AND last_active_at > now() - $2::bigint * interval '1 millisecond'
  AND created_at > now() - $3::bigint * interval '1 millisecond'
ORDER BY last_active_at DESC, id DESC LIMIT $4::bigint OFFSET $5::bigint";

#[derive(Deserialize)]
struct Own {
    username: Option<String>,
    set: Option<i64>,
    code: Option<String>,
}

/// The session's own account; a live session always has one.
fn own(rows: &[String]) -> Result<Own, ReadError> {
    parse(rows)?.pop().ok_or(ReadError::InvalidOutput)
}

async fn profile(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let statement = Statement::new(OWN, Vec::new());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let own = own(&rows)?;
    let now = unix_seconds()?;
    let changeable = own.set.map(|set| set + COOLDOWN).filter(|at| *at > now);
    Ok(json!({"username": own.username, "usernameChangeableAt": changeable}))
}

pub(super) async fn get_profile(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getProfile", || Ok(()), profile).await
}

struct Check {
    kind: &'static str,
    value: String,
}

fn parse_check(raw: Option<&str>) -> Result<Check, Problem> {
    let mut input = Input::query(raw)?;
    let kind = input.required_choice("kind", &["username", "code"]);
    let value = input.required_text("value", 1, 32);
    input.finish()?;
    kind.zip(value)
        .map(|(kind, value)| Check { kind, value })
        .ok_or_else(|| Problem::invalid(Vec::new()))
}

impl Check {
    fn is_valid(&self) -> bool {
        let bytes = self.value.as_bytes();
        if self.kind == "username" {
            (3..=20).contains(&bytes.len())
                && bytes
                    .iter()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_')
        } else {
            (3..=24).contains(&bytes.len()) && bytes.iter().all(u8::is_ascii_alphanumeric)
        }
    }
}

#[derive(Deserialize)]
struct Holders {
    reserved: bool,
    taken: bool,
}

/// What a claim would meet now; it holds nothing back.
async fn check(state: super::State, caller: Caller, check: Check) -> Result<Value, ReadError> {
    let answer = |state| Ok(json!({"kind": check.kind, "value": check.value, "state": state}));
    if !check.is_valid() {
        return answer("invalid");
    }
    let params = vec![check.kind.into(), check.value.as_str().into()];
    let statements = [
        Statement::new(OWN, Vec::new()),
        Statement::new(HELD, params),
    ];
    let [rows, holders] = state.store.read_as(&caller, statements).await?;
    let own = own(&rows)?;
    let holders: Holders = parse(&holders)?.pop().ok_or(ReadError::InvalidOutput)?;
    let mine = if check.kind == "username" {
        own.username
    } else {
        own.code
    };
    answer(
        if mine.is_some_and(|mine| mine.eq_ignore_ascii_case(&check.value)) {
            "yours"
        } else if holders.reserved {
            "reserved"
        } else if holders.taken {
            "taken"
        } else {
            "available"
        },
    )
}

pub(super) async fn check_handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_check(raw.as_deref());
    account::answer(state, &headers, "checkHandle", query, check).await
}

#[derive(Deserialize)]
struct Device {
    id: String,
    device: String,
    region: Option<String>,
    created: u64,
    seen: u64,
    current: bool,
}

fn parse_page(raw: Option<&str>) -> Result<Page, Problem> {
    let mut input = Input::query(raw)?;
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 50, 20);
    input.finish()?;
    Page::new(cursor.as_deref(), limit)
}

/// The sessions still alive, the last used first, the one of this request marked.
async fn sessions(state: super::State, caller: Caller, page: Page) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let params = vec![
        caller.token_hash.as_str().into(),
        Param::Integer(settings.gate.session_idle_ms),
        Param::Integer(settings.gate.session_absolute_ms),
    ];
    let statement = Statement::new(SESSIONS, [params, page.params()].concat());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let mut rows: Vec<Device> = parse(&rows)?;
    let next = page.cut(&mut rows);
    let sessions: Vec<_> = rows
        .iter()
        .map(|row| {
            json!({
                "id": row.id, "device": row.device, "region": row.region, "createdAt": row.created,
                "lastSeenAt": row.seen, "current": row.current,
            })
        })
        .collect();
    Ok(json!({"sessions": sessions, "nextCursor": next, "asOf": unix_seconds()?}))
}

pub(super) async fn list_sessions(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_page(raw.as_deref());
    account::answer(state, &headers, "listSessions", query, sessions).await
}
