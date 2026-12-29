//! What an operation of a signed-in account needs: who is calling, by the session of the cookie, and the answer kept by
//! no cache.
use std::sync::Arc;

use axum::{
    body::Body,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::PgPool;

use super::{
    REQUEST_LIMIT, ReadError, State, Store,
    http::{JSON, Problem},
    input::Input,
    session::{self, Session},
    turnstile::Challenges,
    vendor::Vendor,
};

pub(super) const COOKIE: &str = "__Host-invictus_session";
pub(super) const CLEARED: &str = "__Host-invictus_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax";
pub(super) const PRIVATE: HeaderValue = HeaderValue::from_static("private, no-store");

/// What the operations of an account need.
#[derive(Clone)]
pub struct Accounts {
    /// Connections of the role that may write an account's rows, apart from the one public reads use.
    pub writer: PgPool,
    pub vendor: Vendor,
    /// Without it nobody signs in.
    pub challenges: Option<Arc<dyn Challenges>>,
}

/// The signed-in caller of a request.
#[derive(Clone)]
pub(super) struct Caller {
    /// A uuid; `Store::read_as` scopes a read to it.
    pub(super) principal: String,
    pub(super) token_hash: String,
    pub(super) telegram_subject: Option<String>,
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `8-4-4-4-12` lowercase hex, as Postgres writes a uuid.
pub(super) fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

/// The first session cookie of a request, hashed as it is stored. The service credential is for the internal listener:
/// a request that carries one is nobody's here, whatever it holds.
fn token_hash(headers: &HeaderMap) -> Option<String> {
    if headers.contains_key(header::AUTHORIZATION) {
        return None;
    }
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|text| text.split(';'))
        .filter_map(|pair| pair.split_once('='))
        .find(|(name, _)| name.trim() == COOKIE)
        .map(|(_, value)| value.trim())
        .filter(|value| !value.is_empty())
        .map(|value| hex(&Sha256::digest(value)))
}

const fn anonymous() -> Problem {
    let title = "Authentication required";
    Problem::new(StatusCode::UNAUTHORIZED, "unauthenticated", title)
}

/// The caller of an operation open to anyone, when the request holds a live session. An ended one is refused here too.
pub(super) async fn carried(
    state: &State,
    accounts: &Accounts,
    headers: &HeaderMap,
) -> Result<Option<Caller>, Problem> {
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(anonymous());
    }
    let Some(token_hash) = token_hash(headers) else {
        return Ok(None);
    };
    let gate = &state.settings.now().gate;
    match session::find(&accounts.writer, gate, token_hash).await? {
        Session::Live(caller) => Ok(Some(caller)),
        // The page cannot drop an HttpOnly cookie, and it would block the next sign-in.
        Session::Ended => {
            let ended = Problem::new(StatusCode::UNAUTHORIZED, "session_ended", "Session ended");
            Err(ended.with_cookie(CLEARED))
        }
        Session::Unknown => Ok(None),
    }
}

pub(super) async fn caller(
    state: &State,
    accounts: &Accounts,
    headers: &HeaderMap,
) -> Result<Caller, Problem> {
    // The internal listener names its caller by a linked Telegram user, and never reads a cookie.
    if let Some(keys) = &state.telegram {
        return super::internal::linked(&accounts.writer, keys.as_ref(), headers).await;
    }
    let carried = carried(state, accounts, headers).await?;
    carried.ok_or_else(anonymous)
}

/// Answers a read of the signed-in account. The caller is checked before the input, so an anonymous one learns nothing
/// of the rules, and the answer is kept by no cache.
pub(super) async fn answer<Q, F: Future<Output = Result<Value, ReadError>>>(
    state: State,
    headers: &HeaderMap,
    operation: &'static str,
    query: impl FnOnce() -> Result<Q, Problem>,
    read: impl FnOnce(State, Caller, Q) -> F,
) -> Response {
    let Some(accounts) = state.accounts.clone() else {
        return Problem::not_implemented(operation).into_response();
    };
    let answer = async {
        let caller = caller(&state, &accounts, headers).await?;
        let query = query()?;
        // The policies show an account's rows to the role that writes them, and the role of public reads none.
        let state = State {
            store: Store::Sqlx(accounts.writer),
            ..state
        };
        read(state, caller, query).await.map_err(Problem::from)
    };
    match tokio::time::timeout(REQUEST_LIMIT, answer).await {
        Ok(Ok(body)) => (
            [
                (header::CONTENT_TYPE, JSON),
                (header::CACHE_CONTROL, PRIVATE),
            ],
            Body::from(body.to_string()),
        )
            .into_response(),
        Ok(Err(problem)) => problem.into_response(),
        Err(_) => Problem::from(ReadError::Unavailable).into_response(),
    }
}

/// A page of an account's list: its cursor is the offset the page starts at.
pub(super) struct Page {
    pub(super) offset: i64,
    pub(super) limit: i64,
}

impl Page {
    /// From a `cursor` read off `input`, once the whole input is valid.
    pub(super) fn new(cursor: Option<&str>, limit: i64) -> Result<Self, Problem> {
        let offset = match cursor {
            None => 0,
            Some(text) => Some(text)
                .filter(|text| {
                    (1..=4).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
                })
                .and_then(|text| text.parse().ok())
                .ok_or_else(|| {
                    Problem::new(StatusCode::BAD_REQUEST, "invalid_cursor", "Invalid cursor")
                })?,
        };
        Ok(Self { offset, limit })
    }

    /// The query of an operation that takes a `cursor` alone.
    pub(super) fn of(raw: Option<&str>, limit: i64) -> Result<Self, Problem> {
        let mut input = Input::query(raw)?;
        let cursor = input.text("cursor", 1, 64, None);
        input.finish()?;
        Self::new(cursor.as_deref(), limit)
    }

    /// Cuts the one row read past the page, and gives the cursor of the next one when it was there.
    pub(super) fn cut<T>(&self, rows: &mut Vec<T>) -> Option<String> {
        let limit = usize::try_from(self.limit).unwrap_or(usize::MAX);
        let more = rows.len() > limit;
        rows.truncate(limit);
        more.then(|| (self.offset + self.limit).to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(name: header::HeaderName, value: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(name, HeaderValue::from_static(value))])
    }

    #[test]
    fn a_session_is_named_by_its_own_cookie_alone() {
        let cookie = || with(header::COOKIE, "a=b; __Host-invictus_session=token");
        assert_eq!(token_hash(&cookie()), Some(hex(&Sha256::digest("token"))));
        let mut both = cookie();
        both.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer x"));
        for headers in [
            HeaderMap::new(),
            with(header::COOKIE, "__Host-invictus_session="),
            with(header::COOKIE, "invictus_session=token"),
            both,
        ] {
            assert_eq!(token_hash(&headers), None);
        }
    }

    #[test]
    fn a_page_is_cut_and_its_cursor_is_an_offset() {
        let page = Page::of(Some("cursor=50"), 2).ok().unwrap();
        let mut rows = vec![1, 2, 3];
        assert_eq!(page.cut(&mut rows).as_deref(), Some("52"));
        assert_eq!(rows, [1, 2]);
        assert_eq!(page.cut(&mut rows), None);
        for bad in ["cursor=x", "cursor=-1", "cursor=10000", "cursor="] {
            assert!(Page::of(Some(bad), 2).is_err(), "{bad}");
        }
    }
}
