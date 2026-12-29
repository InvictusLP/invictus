//! Opt-in public read cohort. The calling process owns database identity and TLS.
mod address;
mod analytics;
mod announcements;
mod candles;
mod card;
mod depth;
mod detail;
mod facets;
mod http;
mod input;
mod measurement;
mod network;
mod path;
mod pools;
mod range;
mod rates;
mod ratio;
#[cfg(feature = "public-runtime")]
mod runtime;
#[cfg(feature = "solana-clmm-read")]
pub mod solana_clmm_candles;
mod stats;
mod store;
mod swap;
mod token;
mod tokens;
mod unserved;
#[cfg(feature = "public-runtime")]
pub use runtime::{StartupError, run};

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{Router, http::HeaderValue, middleware::from_fn_with_state, routing::get};
use sqlx::{PgPool, Postgres, Transaction};

use http::{Cache, Problem, WebOrigin};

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

fn chain_slug(caip2: &str) -> Result<&'static str, ReadError> {
    CHAINS
        .iter()
        .find_map(|&(slug, id)| (id == caip2).then_some(slug))
        .ok_or(ReadError::UnknownChain)
}

const MARKET_STALE_SECONDS: u64 = 900; // The default of `api.market.staleAfterSeconds`.
const REQUEST_LIMIT: Duration = Duration::from_secs(2);
const SET_READ_ONLY: &str = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";
const SET_STATEMENT_TIMEOUT: &str = "SET LOCAL statement_timeout = '1000ms'";

/// A read a row security policy would filter is refused, never answered as if the rows did not exist.
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
const ALLOW_POLICIES: &str = "SET LOCAL row_security = on";

/// Freshness windows in seconds; matches the pinned API settings admission/defaults.
#[derive(Clone)]
pub struct Settings {
    network: u64,
    fx: u64,
    web_origin: WebOrigin,
}

impl Settings {
    pub fn new(network_seconds: u64, fx_seconds: u64) -> Option<Self> {
        ((1..=86_400).contains(&network_seconds) && (1..=604_800).contains(&fx_seconds)).then_some(
            Self {
                network: network_seconds,
                fx: fx_seconds,
                web_origin: None,
            },
        )
    }
}

impl Settings {
    /// The only origin a browser may read answers from. `None` for text that is not an origin.
    pub fn with_web_origin(self, origin: &str) -> Option<Self> {
        let parsed = url::Url::parse(origin).ok()?;
        let exact = parsed.origin().ascii_serialization() == origin;
        let secure = parsed.scheme() == "https"
            || (parsed.scheme() == "http"
                && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")));
        Some(Self {
            web_origin: Some(HeaderValue::from_str(origin).ok()?),
            ..self
        })
        .filter(|_| exact && secure)
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            network: 120,
            fx: 7_200,
            web_origin: None,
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
    cache: Arc<Cache>,
}

/// The pool must be independently provisioned and reviewed for read-only grants and TLS.
/// This API does not accept a DSN, mutate pool configuration, or provide fallback data.
pub fn router(pool: PgPool, settings: Settings) -> Router {
    serve(routes(), Store::Sqlx(pool), settings)
}

fn serve(routes: Router<State>, store: Store, settings: Settings) -> Router {
    let web_origin = settings.web_origin.clone();
    let routes = routes
        .fallback(not_found)
        .method_not_allowed_fallback(not_found)
        .with_state(State {
            store,
            settings,
            cache: Arc::default(),
        });
    // Around the whole router, not each route: a router adds `allow` to an answer after a route's own layers.
    Router::new()
        .fallback_service(routes)
        .layer(from_fn_with_state(web_origin, http::shell))
}

async fn not_found() -> Problem {
    Problem::not_found("Not found")
}

fn routes() -> Router<State> {
    let served = Router::new()
        .route("/v1/network", get(network::handle))
        .route("/v1/rates", get(rates::handle))
        .route("/v1/tokens", get(tokens::handle))
        .route("/v1/pools", get(pools::handle))
        .route("/v1/pools/facets", get(facets::handle))
        .route("/v1/tokens/{chain}/{address}", get(token::handle))
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/stats",
            get(stats::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}",
            get(detail::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/analytics",
            get(analytics::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/candles",
            get(candles::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/depth",
            get(depth::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/range-estimate",
            get(range::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/swap-quote",
            get(swap::handle),
        )
        .route("/v1/announcements", get(announcements::handle));
    unserved::routes(served)
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ReadError {
    /// The store did not answer in time, or at all.
    Unavailable,
    UnknownChain,
    /// Postgres refused a value of the request for its type (SQLSTATE class 22).
    RefusedValue,
    /// A stored row breaks the contract. It is never sent.
    InvalidOutput,
    Refused(Box<Problem>),
}

impl From<Problem> for ReadError {
    fn from(problem: Problem) -> Self {
        Self::Refused(Box::new(problem))
    }
}

impl From<sqlx::Error> for ReadError {
    fn from(error: sqlx::Error) -> Self {
        let state = error.as_database_error().and_then(|error| error.code());
        if state.is_some_and(|state| state.starts_with("22")) {
            Self::RefusedValue
        } else {
            Self::Unavailable
        }
    }
}

async fn read_transaction(pool: &PgPool) -> Result<Transaction<'static, Postgres>, ReadError> {
    let mut tx = pool.begin().await?;
    sqlx::query(SET_READ_ONLY).execute(&mut *tx).await?;
    sqlx::query(SET_STATEMENT_TIMEOUT).execute(&mut *tx).await?;
    sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
    Ok(tx)
}

fn unix_seconds() -> Result<i64, ReadError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ReadError::Unavailable)?;
    i64::try_from(now.as_secs()).map_err(|_| ReadError::Unavailable)
}

#[cfg(test)]
mod tests {
    use axum::{
        body::{Body, to_bytes},
        http::{Method, Request, header, response::Parts},
    };
    use serde_json::Value;
    use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
    use tower::ServiceExt;

    use super::*;

    const TRACEPARENT: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    async fn send(app: &Router, method: Method, path: &str) -> (Parts, Value) {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header("traceparent", TRACEPARENT)
            .body(Body::empty())
            .unwrap();
        let (head, body) = app.clone().oneshot(request).await.unwrap().into_parts();
        let body = to_bytes(body, 4096).await.unwrap();
        (head, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn every_refusal_is_a_problem_that_names_its_trace() {
        let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
        pool.close().await;
        let app = router(pool, Settings::default());
        let pool_path = format!("/v1/pools/base/uniswap/v3/base/0x{}", "11".repeat(20));
        for (method, path, status, code) in [
            // The store is closed: a read is unavailable, never an empty answer.
            (Method::GET, "/v1/network".to_owned(), 503, "unavailable"),
            (Method::GET, "/v1/rates".to_owned(), 503, "unavailable"),
            (
                Method::GET,
                "/v1/tokens?chain=base".to_owned(),
                503,
                "unavailable",
            ),
            (Method::GET, "/v1/pools".to_owned(), 503, "unavailable"),
            (
                Method::GET,
                "/v1/pools/facets".to_owned(),
                503,
                "unavailable",
            ),
            (
                Method::GET,
                "/v1/announcements".to_owned(),
                503,
                "unavailable",
            ),
            (
                Method::GET,
                format!("{pool_path}/stats"),
                503,
                "unavailable",
            ),
            (
                Method::GET,
                format!("{pool_path}/zap-quote"),
                501,
                "not_implemented",
            ),
            (Method::GET, "/v1/me".to_owned(), 501, "not_implemented"),
            (
                Method::GET,
                "/v1/pools?chain=bad".to_owned(),
                400,
                "invalid_input",
            ),
            (
                Method::GET,
                "/v1/tokens/base/nope".to_owned(),
                404,
                "not_found",
            ),
            (
                Method::GET,
                "/v1/network/extra".to_owned(),
                404,
                "not_found",
            ),
            (Method::POST, "/v1/rates".to_owned(), 404, "not_found"),
        ] {
            let (head, body) = send(&app, method, &path).await;
            assert_eq!(head.status.as_u16(), status, "{path}");
            assert_eq!(body["code"], code, "{path}");
            assert_eq!(body["status"], status, "{path}");
            assert_eq!(
                body["instance"],
                "urn:trace:4bf92f3577b34da6a3ce929d0e0e4736"
            );
            assert_eq!(head.headers[header::CACHE_CONTROL], "no-store");
            assert_eq!(
                head.headers[header::CONTENT_TYPE],
                "application/problem+json; charset=utf-8"
            );
            assert_eq!(head.headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        }
    }

    #[tokio::test]
    async fn only_the_web_origin_is_answered_across_origins() {
        let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
        pool.close().await;
        let web = "https://app.invictus.test";
        let app = router(pool, Settings::default().with_web_origin(web).unwrap());
        for (origin, allowed) in [(web, true), ("https://evil.test", false)] {
            let request = Request::get("/v1/network")
                .header(header::ORIGIN, origin)
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(request).await.unwrap();
            let headers = response.headers();
            assert_eq!(
                headers
                    .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                    .is_some_and(|value| value == web),
                allowed
            );
            assert_eq!(
                headers.contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS),
                allowed
            );
        }
        for bad in [
            "*",
            "https://app.invictus.test/",
            "http://app.test",
            "app.test",
        ] {
            assert!(Settings::default().with_web_origin(bad).is_none(), "{bad}");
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
