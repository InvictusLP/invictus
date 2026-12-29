//! Opt-in public read cohort. The calling process owns database identity and TLS.
mod account;
mod address;
mod alerts;
mod analytics;
mod announcements;
mod body;
mod calendar;
mod candles;
mod card;
mod depth;
mod detail;
mod document;
mod facets;
mod history;
mod http;
mod inbox;
mod input;
pub mod internal;
#[cfg(feature = "public-runtime")]
mod live;
mod logins;
mod me;
mod measurement;
mod network;
mod operations;
mod path;
mod performance;
mod pools;
mod positions;
mod preferences;
mod privy;
mod profile;
mod range;
mod rates;
mod ratio;
mod replay;
mod results;
mod review;
mod rewards;
#[cfg(feature = "public-runtime")]
mod runtime;
mod search;
mod session;
mod settings;
mod sign_in;
#[cfg(feature = "solana-clmm-read")]
pub mod solana_clmm_candles;
mod stats;
mod step_up;
mod store;
mod summary;
mod swap;
mod telegram;
mod token;
mod tokens;
mod turnstile;
mod unserved;
mod vendor;
mod wallets;
mod write;
#[cfg(feature = "public-runtime")]
pub use runtime::{StartupError, is_ready, run};

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Router,
    http::HeaderValue,
    middleware::from_fn_with_state,
    routing::{delete, get, patch, post},
};
use sqlx::{PgPool, Postgres, Transaction};

pub use account::Accounts;
pub use privy::Privy;
pub use turnstile::{Challenges, Turnstile};
pub use vendor::{
    Family, Logins, Provider, TokenRefusal, Tokens, Told, Vendor, VendorAway, VendorLogin,
    VendorWallet, Wallets,
};
pub use write::Client;

use http::{Browser, Cache, Problem};
use settings::Settings;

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

const REQUEST_LIMIT: Duration = Duration::from_secs(2);
const SET_READ_ONLY: &str = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY";
const SET_STATEMENT_TIMEOUT: &str = "SET LOCAL statement_timeout = '1000ms'";

/// A read a row security policy would filter is refused, never answered as if the rows did not exist.
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
const ALLOW_POLICIES: &str = "SET LOCAL row_security = on";

/// The only origin a browser may read answers from. `None` for text that is not an origin.
fn web_origin(origin: &str) -> Option<url::Url> {
    let parsed = url::Url::parse(origin).ok()?;
    let exact = parsed.origin().ascii_serialization() == origin;
    let secure = parsed.scheme() == "https"
        || (parsed.scheme() == "http"
            && matches!(parsed.host_str(), Some("localhost" | "127.0.0.1")));
    (exact && secure).then_some(parsed)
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
    settings: Arc<Settings>,
    cache: Arc<Cache>,
    /// Without it no operation of an account is served.
    accounts: Option<Accounts>,
    telegram: Option<Arc<dyn internal::TelegramKeys>>,
    /// The web's own origin, which a link in an answer stays on.
    web: Arc<url::Url>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouterError {
    Credential,
    /// The web origin is not an origin a browser sends.
    WebOrigin,
    /// `system.settings` could not be read.
    Settings,
}

/// The pool must be independently provisioned and reviewed for read-only grants and TLS.
/// This API does not accept a DSN, mutate pool configuration, or provide fallback data. Without `accounts` it answers
/// 501 for every operation of an account.
pub async fn router(
    pool: PgPool,
    origin: &str,
    accounts: Option<Accounts>,
) -> Result<Router, RouterError> {
    let origin = web_origin(origin).ok_or(RouterError::WebOrigin)?;
    let store = Store::Sqlx(pool);
    let settings = Settings::kept(store.clone())
        .await
        .map_err(|_| RouterError::Settings)?;
    serve(routes(), store, settings, origin, accounts)
}

fn serve(
    routes: Router<State>,
    store: Store,
    settings: Arc<Settings>,
    web: url::Url,
    accounts: Option<Accounts>,
) -> Result<Router, RouterError> {
    let browser = Browser {
        origin: HeaderValue::from_str(&web.origin().ascii_serialization())
            .map_err(|_| RouterError::WebOrigin)?,
        max_age: settings.now().cors.max_age_seconds.into(),
    };
    let routes = routes
        .fallback(not_found)
        .method_not_allowed_fallback(not_found)
        .with_state(State {
            store,
            cache: Arc::new(Cache::new(Arc::clone(&settings))),
            settings,
            accounts,
            telegram: None,
            web: Arc::new(web),
        });
    // Around the whole router, not each route: a router adds `allow` to an answer after a route's own layers.
    Ok(Router::new()
        .fallback_service(routes)
        .layer(from_fn_with_state(browser, http::shell)))
}

async fn not_found() -> Problem {
    Problem::not_found("Not found")
}

fn routes() -> Router<State> {
    let served = Router::new();
    #[cfg(feature = "public-runtime")]
    let served = served.route("/v1/live", get(live::upgrade));
    let served = served
        .route("/v1/network", get(network::handle))
        .route("/v1/rates", get(rates::handle))
        .route("/v1/search", get(search::handle))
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
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/zap-quote",
            get(swap::zap::handle),
        )
        .route(
            "/v1/pools/{chain}/{protocol}/{variant}/{deployment}/{poolKey}/swap-quote",
            get(swap::handle),
        )
        .route("/v1/me", get(me::handle))
        .route(
            "/v1/me/settings",
            get(preferences::handle).patch(preferences::update),
        )
        .route("/v1/me/consents", post(me::accept_consent))
        .route(
            "/v1/session",
            post(sign_in::create_session).delete(profile::delete_session),
        )
        .route("/v1/me/identities", post(logins::sync_identities))
        .route("/v1/me/step-up", post(step_up::start_step_up))
        .route(
            "/v1/me/wallets",
            get(wallets::list_wallets).post(wallets::create_wallet),
        )
        .route(
            "/v1/me/wallets/{id}/approvals",
            get(wallets::list_approvals),
        )
        .route(
            "/v1/me/wallets/{id}",
            patch(wallets::rename_wallet).delete(wallets::remove_wallet),
        )
        .route("/v1/me/alerts", get(alerts::handle).post(alerts::create))
        .route(
            "/v1/me/alerts/{id}",
            patch(alerts::update).delete(alerts::remove),
        )
        .route("/v1/operations", get(operations::list_operations))
        .route(
            "/v1/operations/{id}",
            get(operations::get_operation).delete(operations::abandon_operation),
        )
        .route("/v1/me/positions", get(positions::handle))
        .route("/v1/me/positions/{id}/replay", get(replay::handle))
        .route("/v1/me/portfolio/summary", get(summary::handle))
        .route("/v1/me/portfolio/performance", get(performance::handle))
        .route("/v1/me/portfolio/history", get(history::handle))
        .route("/v1/me/portfolio/calendar", get(calendar::handle))
        .route("/v1/me/profile", get(profile::get_profile))
        .route("/v1/me/handles/check", get(profile::check_handle))
        .route(
            "/v1/me/sessions",
            get(profile::list_sessions).delete(profile::end_other_sessions),
        )
        .route("/v1/me/sessions/{id}", delete(profile::revoke_session))
        .route("/v1/me/profile/username", post(profile::claim_username))
        .route(
            "/v1/me/telegram/link-code",
            post(telegram::create_link_code),
        )
        .route("/v1/me/inbox", get(inbox::handle).patch(inbox::mark_read))
        .route("/v1/me/rewards/code", post(rewards::claim_code))
        .route("/v1/me/rewards/leaderboard", get(rewards::list_leaderboard))
        .route("/v1/me/rewards/referred", get(rewards::list_referred))
        .route("/v1/me/rewards/claims", get(rewards::list_claims))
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
    /// A stored row holds what this read has no way to state. It is never guessed.
    Unstated,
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

/// A transaction on a connection of the pool. The future is boxed: it holds a whole TLS handshake, which every request
/// would else carry on its stack.
async fn begin(pool: &PgPool) -> Result<Transaction<'static, Postgres>, ReadError> {
    Ok(Box::pin(pool.begin()).await?)
}

async fn read_transaction(pool: &PgPool) -> Result<Transaction<'static, Postgres>, ReadError> {
    let mut tx = begin(pool).await?;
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

    const WEB: &str = "https://app.invictus.test";

    fn closed(pool: PgPool) -> Router {
        let origin = web_origin(WEB).unwrap();
        serve(routes(), Store::Sqlx(pool), Arc::default(), origin, None).unwrap()
    }

    #[tokio::test]
    async fn no_router_without_a_first_read_of_the_settings() {
        let pool = PgPoolOptions::new().connect_lazy_with(PgConnectOptions::new());
        pool.close().await;
        let made = router(pool.clone(), WEB, None).await;
        assert_eq!(made.err(), Some(RouterError::Settings));
        assert_eq!(
            router(pool, "*", None).await.err(),
            Some(RouterError::WebOrigin)
        );
    }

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
        let app = closed(pool);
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
                format!("{pool_path}/zap-quote?range=custom&amountQuote=100"),
                400,
                "invalid_input",
            ),
            (Method::GET, "/v1/me".to_owned(), 501, "not_implemented"),
            // Ported, but this router was given no accounts.
            (
                Method::GET,
                "/v1/me/profile".to_owned(),
                501,
                "not_implemented",
            ),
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
            (Method::POST, "/v1/rates".to_owned(), 403, "cross_site"),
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
        let web = WEB;
        let app = closed(pool);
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
            assert!(web_origin(bad).is_none(), "{bad}");
        }
    }
}
