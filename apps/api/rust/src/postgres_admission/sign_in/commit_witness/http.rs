//! Local HTTP composition proof. No provider credentials or runtime mount.
use super::*;
use axum::{
    Json,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use zeroize::Zeroizing;

const NAME: &str = "__Host-invictus_session";
const DEVICE: &str = "fixture-native-cookie-201";
const HORIZON_MS: i64 = 90_000;

pub(in crate::postgres_admission::sign_in) struct LocalCookie(Zeroizing<String>);

impl LocalCookie {
    pub(in crate::postgres_admission::sign_in) fn from_fixture_random(raw: [u8; 32]) -> Self {
        Self(Zeroizing::new(
            URL_SAFE_NO_PAD.encode(Zeroizing::new(raw).as_slice()),
        ))
    }

    fn draft(&self) -> FreshSessionDraft {
        FreshSessionDraft {
            digest: Sha256::digest(self.0.as_bytes()).into(),
            device: DEVICE.into(),
        }
    }

    fn header(&self, deadline: Instant) -> Option<HeaderValue> {
        let left = remaining_seconds(deadline.checked_duration_since(Instant::now())?)?;
        let value = Zeroizing::new(format!(
            "{NAME}={}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={left}",
            self.0.as_str()
        ));
        let mut header = HeaderValue::from_str(&value).ok()?;
        header.set_sensitive(true);
        Some(header)
    }
}

fn remaining_seconds(remaining: Duration) -> Option<u64> {
    let seconds = remaining.as_secs();
    (1..=HORIZON_MS.unsigned_abs() / 1000)
        .contains(&seconds)
        .then_some(seconds)
}

fn has_carried_cookie(headers: &HeaderMap) -> bool {
    headers.get_all(header::COOKIE).iter().any(|line| {
        line.to_str().map_or(true, |s| {
            s.split(';').any(|part| {
                let name = part.split_once('=').map_or(part, |(name, _)| name);
                name.trim() == NAME
            })
        })
    })
}

pub(in crate::postgres_admission::sign_in) async fn respond(
    pool: &PgPool,
    writer: &redis::Client,
    reader: &redis::Client,
    proof: &VerifiedSignIn,
    inbound: &HeaderMap,
    cookie: &LocalCookie,
) -> Response {
    if has_carried_cookie(inbound) {
        return problem(StatusCode::CONFLICT, "session_already_present");
    }
    let Ok(session) = commit_fixture_admission(pool, proof, cookie.draft()).await else {
        return unavailable();
    };
    let Ok(account) = session.account_payload(pool).await else {
        let _ = session.revoke_exact_sql(pool).await;
        return unavailable();
    };
    let Ok(binding) =
        HeaderValue::from_str(&account_read::binding(&session.digest, &session.principal))
    else {
        let _ = session.revoke_exact_sql(pool).await;
        return unavailable();
    };
    // Prepare bytes first so serialization can't discover a bad response
    // after we publish. Credentials remain local until both stores confirm.
    let mut response = (
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(account),
    )
        .into_response();
    if response.status() != StatusCode::CREATED {
        let _ = session.revoke_exact_sql(pool).await;
        return unavailable();
    }
    let Ok(deadline) = session
        .publish_and_confirm(pool, writer, reader, HORIZON_MS)
        .await
    else {
        let _ = session.revoke_exact_sql(pool).await;
        return unavailable();
    };
    let Some(value) = cookie.header(deadline) else {
        let _ = session.revoke_exact_sql(pool).await;
        let _ = session.cancel_exact_cache(writer, reader, HORIZON_MS).await;
        return unavailable();
    };
    response.headers_mut().insert(header::SET_COOKIE, value);
    response
        .headers_mut()
        .insert(account_read::ISSUED_BINDING, binding);
    response
}

fn unavailable() -> Response {
    problem(StatusCode::SERVICE_UNAVAILABLE, "unavailable")
}

fn problem(status: StatusCode, code: &str) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "application/problem+json"),
        ],
        Json(serde_json::json!({"type":"about:blank","status":status.as_u16(),"code":code})),
    )
        .into_response()
}

#[test]
fn conservative_cookie_lifetime_and_carried_cookie_detection() {
    assert_eq!(remaining_seconds(Duration::from_millis(1999)), Some(1));
    assert_eq!(remaining_seconds(Duration::from_millis(999)), None);
    assert_eq!(remaining_seconds(Duration::ZERO), None);
    assert_eq!(remaining_seconds(Duration::from_secs(91)), None);
    let mut headers = HeaderMap::new();
    headers.append(
        header::COOKIE,
        HeaderValue::from_static("theme=day; foo=bar"),
    );
    assert!(!has_carried_cookie(&headers));
    headers.append(
        header::COOKIE,
        HeaderValue::from_static("x=y; __Host-invictus_session=value"),
    );
    assert!(has_carried_cookie(&headers));
}

pub(in crate::postgres_admission::sign_in) fn fixture_already_consumed() -> Response {
    problem(StatusCode::CONFLICT, "fixture_already_consumed")
}

pub(in crate::postgres_admission::sign_in) use self::account_read::get_account;
mod account_read;

pub(in crate::postgres_admission::sign_in) use self::logout::delete_session;
mod logout;

pub(in crate::postgres_admission::sign_in) use self::positions::get_positions;
mod positions;
