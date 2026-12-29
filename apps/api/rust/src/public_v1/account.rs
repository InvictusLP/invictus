//! What an operation of a signed-in account needs: who is calling, and a read that row security scopes to them. Where
//! sessions live is behind `Sessions`. Without one the operations of an account are not served at all.
use std::{future::Future, pin::Pin, sync::Arc};

use axum::{
    body::Body,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::PgPool;

use super::{
    REQUEST_LIMIT, ReadError, State,
    http::{JSON, Problem},
    input::Input,
};

const COOKIE: &str = "__Host-invictus_session";
pub(super) const CLEARED: &str = "__Host-invictus_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax";
pub(super) const PRIVATE: HeaderValue = HeaderValue::from_static("private, no-store");

/// What the session store knows of a cookie.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Session {
    /// The principal's uuid.
    Live(String),
    /// Revoked, or past its idle or absolute limit.
    Ended,
    Unknown,
}

/// The session store could not answer. The request is refused, never treated as signed out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SessionsAway;

pub type Found<'a> = Pin<Box<dyn Future<Output = Result<Session, SessionsAway>> + Send + 'a>>;

pub type Done<'a> = Pin<Box<dyn Future<Output = Result<(), SessionsAway>> + Send + 'a>>;

/// Where sessions are looked up, by the hex SHA-256 of the cookie's value.
pub trait Sessions: Send + Sync {
    fn find<'a>(&'a self, token_hash: &'a str) -> Found<'a>;

    /// Ends sessions, so that `find` calls each `Ended` for at least `keep_ms` and never `Unknown`. It is asked before
    /// the record of them commits: should that fail, a session is refused while its row is live, the safe side.
    fn end<'a>(&'a self, token_hashes: &'a [String], keep_ms: i64) -> Done<'a>;
}

/// What the operations of an account need.
#[derive(Clone)]
pub struct Accounts {
    pub sessions: Arc<dyn Sessions>,
    /// Connections of the role that may write an account's rows, apart from the one public reads use.
    pub writer: PgPool,
}

/// The signed-in caller of a request.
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

/// The first session cookie of a request, hashed as it is stored.
fn token_hash(headers: &HeaderMap) -> Option<String> {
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

pub(super) async fn caller(
    sessions: &dyn Sessions,
    headers: &HeaderMap,
) -> Result<Caller, Problem> {
    let refused = |code, title| Problem::new(StatusCode::UNAUTHORIZED, code, title);
    let anonymous = || refused("unauthenticated", "Authentication required");
    // The service credential is for the internal listener; one sent here is refused, whatever it holds.
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(anonymous());
    }
    let token_hash = token_hash(headers).ok_or_else(anonymous)?;
    match sessions.find(&token_hash).await {
        Ok(Session::Live(principal)) if is_uuid(&principal) => Ok(Caller {
            principal,
            token_hash,
            telegram_subject: None,
        }),
        Ok(Session::Ended) => {
            // The page cannot drop an HttpOnly cookie, and it would block the next sign-in.
            Err(refused("session_ended", "Session ended").with_cookie(CLEARED))
        }
        Ok(Session::Unknown) => Err(anonymous()),
        Ok(Session::Live(_)) | Err(SessionsAway) => Err(ReadError::Unavailable.into()),
    }
}

pub(super) async fn resolve(state: &State, headers: &HeaderMap) -> Result<Caller, Problem> {
    let accounts = state.accounts.as_ref().ok_or(ReadError::Unavailable)?;
    match &state.telegram {
        Some(keys) => super::internal::linked(&accounts.writer, keys.as_ref(), headers).await,
        None => caller(&*accounts.sessions, headers).await,
    }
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
    if state.accounts.is_none() {
        return Problem::not_implemented(operation).into_response();
    }
    let answer = async {
        let caller = resolve(&state, headers).await?;
        let query = query()?;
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

    struct Fixed(Result<Session, SessionsAway>);

    impl Sessions for Fixed {
        fn find<'a>(&'a self, _: &'a str) -> Found<'a> {
            Box::pin(async { self.0.clone() })
        }

        fn end<'a>(&'a self, _: &'a [String], _: i64) -> Done<'a> {
            Box::pin(async { Ok(()) })
        }
    }

    fn with(name: header::HeaderName, value: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(name, HeaderValue::from_static(value))])
    }

    #[tokio::test]
    async fn only_a_live_session_is_a_caller() {
        let id = "0190a0b0-0000-7000-8000-000000000001";
        let live = || Fixed(Ok(Session::Live(id.to_owned())));
        let cookie = || with(header::COOKIE, "a=b; __Host-invictus_session=token");
        let found = caller(&live(), &cookie()).await.ok();
        assert_eq!(found.map(|caller| caller.principal).as_deref(), Some(id));

        let refused = |status, code, title| Some(Problem::new(status, code, title));
        let anonymous = || {
            refused(
                StatusCode::UNAUTHORIZED,
                "unauthenticated",
                "Authentication required",
            )
        };
        let mut both = cookie();
        both.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer x"));
        for headers in [
            HeaderMap::new(),
            with(header::COOKIE, "__Host-invictus_session="),
            with(header::COOKIE, "invictus_session=token"),
            both,
        ] {
            assert_eq!(caller(&live(), &headers).await.err(), anonymous());
        }
        let unknown = Fixed(Ok(Session::Unknown));
        assert_eq!(caller(&unknown, &cookie()).await.err(), anonymous());
        // A store that is away, or that names no uuid, is not a signed-out caller.
        for broken in [
            Err(SessionsAway),
            Ok(Session::Live("' OR 1=1".to_owned())),
            Ok(Session::Live(id.to_uppercase())),
        ] {
            assert_eq!(
                caller(&Fixed(broken), &cookie()).await.err(),
                Some(ReadError::Unavailable.into())
            );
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
