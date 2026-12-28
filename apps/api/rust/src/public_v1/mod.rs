//! Opt-in public read cohort. The calling process owns database identity and TLS.
mod announcements;
mod facets;
mod measurement;
mod network;
mod pools;
mod rates;
#[cfg(feature = "public-runtime")]
mod runtime;
#[cfg(feature = "solana-clmm-read")]
pub mod solana_clmm_candles;
mod tokens;
#[cfg(feature = "public-runtime")]
pub use runtime::{StartupError, run};

use std::{
    future::Future,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json, Router,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Serialize;
use sqlx::{PgPool, Postgres, Transaction};

// Migration mirror of packages/core/src/chain/slug.ts. Never guess a chain id.
const CHAINS: [(&str, &str); 7] = [
    ("solana", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"),
    ("ethereum", "eip155:1"),
    ("base", "eip155:8453"),
    ("robinhood", "eip155:4663"),
    ("bsc", "eip155:56"),
    ("arc", "eip155:5042"),
    ("hyperevm", "eip155:999"),
];

fn chain_id(slug: &str) -> Option<&'static str> {
    CHAINS
        .iter()
        .find_map(|&(name, id)| (name == slug).then_some(id))
}

// Discover list/drawer scope only; identity and private routes remain scalar.
fn discover_chains(value: &str) -> Option<Vec<&'static str>> {
    let mut ids = Vec::new();
    for slug in value.split(',') {
        let id = chain_id(slug)?;
        if ids.len() == CHAINS.len() || ids.contains(&id) {
            return None;
        }
        ids.push(id);
    }
    ids.sort_unstable();
    Some(ids)
}

const REQUEST_LIMIT: Duration = Duration::from_secs(2);
const SET_READ_ONLY: &str = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";
const SET_STATEMENT_TIMEOUT: &str = "SET LOCAL statement_timeout = '1000ms'";

/// Freshness windows in seconds; matches the pinned API settings admission/defaults.
#[derive(Clone, Copy)]
pub struct Settings {
    network: u64,
    fx: u64,
}

impl Settings {
    pub fn new(network_seconds: u64, fx_seconds: u64) -> Option<Self> {
        ((1..=86_400).contains(&network_seconds) && (1..=604_800).contains(&fx_seconds)).then_some(
            Self {
                network: network_seconds,
                fx: fx_seconds,
            },
        )
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            network: 120,
            fx: 7_200,
        }
    }
}

#[derive(Clone)]
enum Store {
    Sqlx(PgPool),
    #[cfg(feature = "public-runtime")]
    Pinned(runtime::Reader),
}

#[derive(Clone)]
struct State {
    store: Store,
    settings: Settings,
}

/// The pool must be independently provisioned and reviewed for read-only grants and TLS.
/// This API does not accept a DSN, mutate pool configuration, or provide fallback data.
pub fn router(pool: PgPool, settings: Settings) -> Router {
    routes().with_state(State {
        store: Store::Sqlx(pool),
        settings,
    })
}

fn routes() -> Router<State> {
    Router::new()
        .route("/v1/network", get(network::handle))
        .route("/v1/rates", get(rates::handle))
        .route("/v1/tokens", get(tokens::handle))
        .route("/v1/pools", get(pools::handle))
        .route("/v1/pools/facets", get(facets::handle))
        .route("/v1/announcements", get(announcements::handle))
}

#[derive(Debug, PartialEq, Eq)]
enum ReadError {
    Unavailable,
    UnknownChain,
    InvalidInput,
    InvalidPoolQuery,
    InvalidTokenQuery,
    UnsupportedScope,
    InvalidOutput,
}

impl From<sqlx::Error> for ReadError {
    fn from(_: sqlx::Error) -> Self {
        Self::Unavailable
    }
}

async fn read_transaction(pool: &PgPool) -> Result<Transaction<'static, Postgres>, ReadError> {
    let mut tx = pool.begin().await?;
    sqlx::query(SET_READ_ONLY).execute(&mut *tx).await?;
    sqlx::query(SET_STATEMENT_TIMEOUT).execute(&mut *tx).await?;
    Ok(tx)
}

fn unix_seconds() -> Result<i64, ReadError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ReadError::Unavailable)?;
    i64::try_from(now.as_secs()).map_err(|_| ReadError::Unavailable)
}

async fn answer<T: Serialize>(
    read: impl Future<Output = Result<T, ReadError>>,
    unavailable_title: &'static str,
) -> Response {
    let mut response = match tokio::time::timeout(REQUEST_LIMIT, read).await {
        Ok(Ok(body)) => Json(body).into_response(),
        Ok(Err(ReadError::UnknownChain)) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Internal error",
            "internal_error",
        ),
        Ok(Err(ReadError::InvalidInput)) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid pool filter",
            "invalid_input",
        ),
        Ok(Err(ReadError::InvalidTokenQuery)) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid token registry query",
            "invalid_input",
        ),
        Ok(Err(ReadError::InvalidPoolQuery)) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid pool list query",
            "invalid_input",
        ),
        Ok(Err(ReadError::UnsupportedScope)) => problem(
            StatusCode::NOT_IMPLEMENTED,
            "Pool list scope is not available",
            "unsupported_scope",
        ),
        Ok(Err(ReadError::InvalidOutput)) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Internal error",
            "invalid_output",
        ),
        _ => problem(
            StatusCode::SERVICE_UNAVAILABLE,
            unavailable_title,
            "unavailable",
        ),
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn problem(status: StatusCode, title: &'static str, code: &'static str) -> Response {
    #[derive(Serialize)]
    struct Problem {
        #[serde(rename = "type")]
        kind: &'static str,
        title: &'static str,
        status: u16,
        code: &'static str,
    }
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        Json(Problem {
            kind: "about:blank",
            title,
            status: status.as_u16(),
            code,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use axum::{
        body::{Body, to_bytes},
        http::{Method, Request},
    };
    use serde_json::{Value, json};
    use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
    use tower::ServiceExt;

    use super::*;

    #[tokio::test]
    async fn router_claims_only_public_read_cohort_and_does_not_fallback() {
        let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
        pool.close().await;
        let app = router(pool, Settings::default());
        for (path, title) in [
            ("/v1/network", "Network data unavailable"),
            ("/v1/rates", "Exchange rates unavailable"),
            ("/v1/tokens?chain=base", "Token registry unavailable"),
            ("/v1/pools", "Pool data unavailable"),
            ("/v1/pools/facets", "Pool filter counts unavailable"),
            ("/v1/announcements", "Announcements unavailable"),
        ] {
            let req = Request::get(path).body(Body::empty()).unwrap();
            let (head, body) = app.clone().oneshot(req).await.unwrap().into_parts();
            assert_eq!(head.status, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(head.headers[header::CACHE_CONTROL], "no-store");
            assert_eq!(
                head.headers[header::CONTENT_TYPE],
                "application/problem+json"
            );
            let body: Value = serde_json::from_slice(&to_bytes(body, 1024).await.unwrap()).unwrap();
            assert_eq!(
                body,
                json!({"type":"about:blank","title":title,"status":503,"code":"unavailable"})
            );
        }
        for (method, path, status) in [
            (Method::POST, "/v1/rates", StatusCode::METHOD_NOT_ALLOWED),
            (Method::POST, "/v1/network", StatusCode::METHOD_NOT_ALLOWED),
            (Method::GET, "/v1/network/extra", StatusCode::NOT_FOUND),
            (Method::GET, "/v1/me", StatusCode::NOT_FOUND),
            (
                Method::GET,
                "/v1/pools/facets?chain=eip155:1",
                StatusCode::BAD_REQUEST,
            ),
            (
                Method::GET,
                "/v1/pools/facets?chain=base&chain=ethereum",
                StatusCode::BAD_REQUEST,
            ),
            (
                Method::POST,
                "/v1/pools/facets",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/v1/announcements",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
        ] {
            let req = Request::builder()
                .method(method)
                .uri(path)
                .body(Body::empty())
                .unwrap();
            assert_eq!(app.clone().oneshot(req).await.unwrap().status(), status);
        }
    }

    #[test]
    fn public_settings_use_incumbent_limits_and_defaults() {
        let default = Settings::default();
        assert_eq!((default.network, default.fx), (120, 7_200));
        assert!(Settings::new(1, 1).is_some());
        assert!(Settings::new(86_400, 604_800).is_some());
        assert!(Settings::new(0, 1).is_none());
        assert!(Settings::new(1, 0).is_none());
        assert!(Settings::new(86_401, 1).is_none());
        assert!(Settings::new(1, 604_801).is_none());
    }
}
