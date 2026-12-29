//! `GET /v1/me/profile`, `GET /v1/me/handles/check` and `GET /v1/me/sessions`: an account's name, what a claim of one
//! would meet now, and the devices it is signed in on.
use axum::{
    extract::{RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    body::{self, Shape, required},
    http::Problem,
    input::Input,
    path::public_id,
    store::{Param, Statement, parse},
    unix_seconds,
    write::{self, Route, Sent, Write},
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

/// When a name set at `set` can next change; nothing when it can now.
pub(super) fn changeable(set: Option<i64>, now: i64) -> Option<i64> {
    set.map(|set| set + COOLDOWN).filter(|at| *at > now)
}

fn shown(username: &Option<String>, changeable: Option<i64>) -> Value {
    json!({"username": username, "usernameChangeableAt": changeable})
}

async fn profile(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let statement = Statement::new(OWN, Vec::new());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let own = own(&rows)?;
    Ok(shown(&own.username, changeable(own.set, unix_seconds()?)))
}

pub(super) async fn get_profile(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getProfile", || Ok(()), profile).await
}

fn is_username(text: &str) -> bool {
    (3..=20).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub(super) fn is_code(text: &str) -> bool {
    (3..=24).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric())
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
        if self.kind == "username" {
            is_username(&self.value)
        } else {
            is_code(&self.value)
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

const USERNAME: Shape = Shape::Closed(&[required(
    "username",
    Shape::Like(is_username, "From 3 to 20 lowercase letters, digits and _"),
)]);

#[derive(Deserialize)]
struct Claim {
    username: String,
}

/// Refuses a claim of a kept name, or one made before the cooldown of the last has passed.
pub(super) async fn claimable(
    write: &mut Write,
    kind: &str,
    name: &str,
    until: Option<i64>,
    refusals: [&'static str; 2],
) -> Result<(), ReadError> {
    let [cooling, kept] = refusals;
    if until.is_some() {
        return Err(Problem::conflict("change_cooldown", cooling).into());
    }
    let reserved = "SELECT 1 AS n FROM users.reserved_handles WHERE name = lower($2::text) AND kind IN ($1::text, 'both')";
    let found: Option<Value> = write
        .first(reserved, vec![kind.into(), name.into()])
        .await?;
    if found.is_some() {
        return Err(Problem::conflict("reserved", kept).into());
    }
    Ok(())
}

/// First come, first served. The name the account already holds is answered as it is, and its cooldown runs on.
async fn claim(_: &super::State, write: &mut Write, claim: Claim) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let held: Option<Own> = write
        .first(&format!("{OWN} FOR UPDATE"), Vec::new())
        .await?;
    let held = held.ok_or(ReadError::Unstated)?;
    let until = changeable(held.set, now);
    let is_same = |mine: &String| mine.eq_ignore_ascii_case(&claim.username);
    if held.username.as_ref().is_some_and(is_same) {
        return Ok(shown(&held.username, until));
    }
    let refusals = [
        "The username can change once 30 days have passed",
        "That username is kept",
    ];
    claimable(write, "username", &claim.username, until, refusals).await?;
    let sql = "UPDATE users.principals SET username = $1::text, username_set_at = to_timestamp($2::bigint)
      WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
    let params = vec![claim.username.as_str().into(), Param::Integer(now)];
    write
        .take(sql, params, || {
            Problem::conflict("taken", "That username is taken")
        })
        .await?;
    Ok(shown(&Some(claim.username), changeable(Some(now), now)))
}

pub(super) async fn claim_username(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "claimUsername",
        "post /v1/me/profile/username",
        StatusCode::OK,
    );
    write::answer(
        state,
        sent,
        route,
        |_, sent| body::take(sent, &USERNAME),
        claim,
    )
    .await
}

#[derive(Deserialize)]
struct Over {
    hash: String,
    current: bool,
}

/// Ends the sessions `which` picks among the live ones and says how many; `which` may read the caller's own as `$1`.
/// The store refuses them before the record commits, so no answer says a session ended that still opens the account.
async fn end(
    state: &super::State,
    write: &mut Write,
    which: &str,
    id: Option<String>,
) -> Result<usize, ReadError> {
    let sql = format!(
        "UPDATE users.sessions SET revoked_at = now() WHERE revoked_at IS NULL AND {which}
         RETURNING encode(token_hash, 'hex') AS hash, token_hash = decode($1::text, 'hex') AS current"
    );
    let mut params = vec![write.caller.token_hash.as_str().into()];
    params.extend(id.map(|id| Param::Text(Some(id))));
    let ended: Vec<Over> = parse(&write.rows(Statement::new(sql, params)).await?)?;
    if ended.is_empty() {
        return Ok(0);
    }
    if ended.iter().any(|session| session.current) {
        write.clear_cookie();
    }
    let hashes: Vec<_> = ended.into_iter().map(|session| session.hash).collect();
    let keep = state.settings.now().gate.session_absolute_ms;
    let accounts = state.accounts.as_ref().ok_or(ReadError::Unavailable)?;
    let told = accounts.sessions.end(&hashes, keep).await;
    told.map_err(|_| ReadError::Unavailable)?;
    // Last: the log's one lock is held from here to the commit, and must not wait for the session store.
    let count = json!({"count": hashes.len()});
    write.audit("session_revoke", None, count).await?;
    Ok(hashes.len())
}

pub(super) async fn delete_session(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "deleteSession",
        "delete /v1/session",
        StatusCode::NO_CONTENT,
    );
    let run = async |state: &super::State, write: &mut Write, (): ()| {
        end(state, write, "token_hash = decode($1::text, 'hex')", None).await?;
        write.clear_cookie();
        Ok(Value::Null)
    };
    write::answer(state, sent, route, |_, _| Ok(()), run).await
}

pub(super) async fn end_other_sessions(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "endOtherSessions",
        "delete /v1/me/sessions",
        StatusCode::NO_CONTENT,
    );
    let run = async |state: &super::State, write: &mut Write, (): ()| {
        end(state, write, "token_hash <> decode($1::text, 'hex')", None).await?;
        Ok(Value::Null)
    };
    write::answer(state, sent, route, |_, _| Ok(()), run).await
}

/// One session of the account by its id; another account's answers like one that does not exist.
pub(super) async fn revoke_session(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "revokeSession",
        "delete /v1/me/sessions/{id}",
        StatusCode::NO_CONTENT,
    );
    let run = async |state: &super::State, write: &mut Write, id: String| {
        if end(state, write, "public_id = $2::text", Some(id)).await? == 0 {
            return Err(Problem::not_found("Not found").into());
        }
        Ok(Value::Null)
    };
    write::answer(state, sent, route, |path, _| public_id(path), run).await
}
