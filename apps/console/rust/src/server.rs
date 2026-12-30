use crate::{
    AddressGate, AddressRefusal, Role, SessionHeaders, SessionUnavailable, reads,
    settings::Settings, touch_on,
};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Request, State},
    http::{Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};
use tokio_postgres::{Client, Config};
use tokio_postgres_rustls::MakeRustlsConnect;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Problem(pub u16, pub &'static str);
pub(crate) const BAD: Problem = Problem(400, "Bad request");
pub(crate) const DOWN: Problem = Problem(503, "Unavailable");
const SIGN_IN: Problem = Problem(401, "Sign in required");
const FORBIDDEN: Problem = Problem(403, "Forbidden");
const ROLE: Problem = Problem(403, "Your role does not allow this");

impl From<tokio_postgres::Error> for Problem {
    fn from(error: tokio_postgres::Error) -> Self {
        // Only the SQLSTATE is safe here. PostgreSQL details can contain personal data.
        eprintln!(
            "console query failed ({})",
            error.code().map_or("connection or type", |c| c.code())
        );
        DOWN
    }
}
impl From<SessionUnavailable> for Problem {
    fn from(_: SessionUnavailable) -> Self {
        DOWN
    }
}
impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.0).unwrap_or(StatusCode::SERVICE_UNAVAILABLE);
        (
            status,
            [(
                header::CONTENT_TYPE,
                "application/problem+json; charset=utf-8",
            )],
            Json(json!({"type":"about:blank","title":self.1,"status":self.0})),
        )
            .into_response()
    }
}

struct Console {
    db: Config,
    tls: MakeRustlsConnect,
    origin: String,
    slots: Semaphore,
    settings: Mutex<Option<(Instant, Arc<Settings>)>>,
    gate: Mutex<AddressGate>,
}

impl Console {
    async fn connect(&self) -> Result<Client, Problem> {
        let (client, driver) = self.db.connect(self.tls.clone()).await?;
        tokio::spawn(async move {
            if driver.await.is_err() {
                eprintln!("console connection closed unexpectedly")
            }
        });
        Ok(client)
    }

    async fn access(&self, address: SocketAddr) -> Result<Arc<Settings>, Problem> {
        let mut cache = self.settings.lock().await;
        if cache
            .as_ref()
            .is_none_or(|(at, _)| at.elapsed() >= Duration::from_secs(30))
        {
            let settings = Settings::load(&self.connect().await?).await?;
            let (ranges, rate) = settings.access()?;
            self.gate.lock().await.configure(ranges, rate);
            *cache = Some((Instant::now(), Arc::new(settings)));
        }
        self.gate
            .lock()
            .await
            .check(address)
            .map_err(|why| match why {
                AddressRefusal::RateLimited => Problem(429, "Too many requests"),
                AddressRefusal::Forbidden => FORBIDDEN,
                AddressRefusal::Unavailable => DOWN,
            })?;
        cache.as_ref().map(|(_, v)| v.clone()).ok_or(DOWN)
    }

    async fn read(&self, address: SocketAddr, request: Request) -> Result<Value, Problem> {
        let path = request.uri().path();
        if matches!(path, "/livez" | "/readyz")
            && matches!(
                address.ip().to_canonical(),
                std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
                    | std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)
            )
        {
            if path == "/readyz" {
                let _slot = self.slots.try_acquire().map_err(|_| DOWN)?;
                self.connect().await?.query_one("SELECT 1", &[]).await?;
            }
            return Ok(json!({"status":"ok"}));
        }
        let settings = self.access(address).await?;
        let preview = request.method() == Method::POST;
        if preview
            && request
                .headers()
                .get(header::ORIGIN)
                .and_then(|x| x.to_str().ok())
                != Some(&self.origin)
        {
            return Err(FORBIDDEN);
        }
        let headers = SessionHeaders::parse(request.headers()).ok_or(SIGN_IN)?;
        let (parts, body) = request.into_parts();
        let body = if preview {
            Some(axum::body::to_bytes(body, 65536).await.map_err(|_| BAD)?)
        } else {
            None
        };
        let _slot = self.slots.try_acquire().map_err(|_| DOWN)?;
        let mut db = self.connect().await?;
        // UPDATE serializes touches on one cookie. At READ COMMITTED the next request
        // rechecks the updated row rather than failing with a serialization error.
        let tx = db.transaction().await?;
        tx.batch_execute("SET LOCAL row_security=on; SET LOCAL TIME ZONE 'UTC'")
            .await?;
        let actor = touch_on(&tx, &headers, &settings.limits()?)
            .await?
            .ok_or(SIGN_IN)?;
        let path = parts.uri.path();
        let audit = matches!(path, "/audit" | "/audit/verify");
        let needed = if audit { "operator" } else { "viewer" };
        let allowed = match actor.role {
            Role::Viewer => !audit,
            Role::Operator | Role::Admin => true,
        };
        // Hold the active role through the read. A concurrent demotion must either
        // take effect before this check or wait until the read completes.
        if !allowed {
            return Err(ROLE);
        }
        tx.query_opt(
            "SELECT console.require_role(id,$2) FROM console.maintainers
             WHERE current_user='console' AND id=$1::text::uuid AND removed_at IS NULL
               AND (role IN ('admin','operator') OR ($2='viewer' AND role='viewer'))
             FOR SHARE",
            &[&actor.id, &needed],
        )
        .await
        .map_err(|error| {
            if error.code() == Some(&tokio_postgres::error::SqlState::INSUFFICIENT_PRIVILEGE) {
                ROLE
            } else {
                error.into()
            }
        })?
        .ok_or(ROLE)?;
        // Aggregate pages must not silently count a subset if a console policy disappears.
        let protected_table = match path {
            "/overview" | "/suspensions" => Some(("compliance", "suspensions")),
            "/traders" => Some(("social", "traders")),
            "/analytics/signups" => Some(("users", "principals")),
            "/operations/stuck" => Some(("execution", "operations")),
            "/deliveries" => Some(("alert", "deliveries")),
            _ => None,
        };
        if let Some((schema, table)) = protected_table {
            let row = tx
                .query_one(include_str!("sql/visibility.sql"), &[&schema, &table])
                .await?;
            if !row.try_get::<_, bool>(0)? {
                return Err(DOWN);
            }
        }
        let result = reads::answer(&tx, &parts.uri, body.as_deref(), &actor, &settings).await?;
        tx.commit().await?;
        Ok(result)
    }
}

async fn respond(
    State(console): State<Arc<Console>>,
    ConnectInfo(address): ConnectInfo<SocketAddr>,
    request: Request,
) -> Result<Json<Value>, Problem> {
    timeout(Duration::from_secs(5), console.read(address, request))
        .await
        .map_err(|_| DOWN)?
        .map(Json)
}

pub fn router(db: Config, tls: MakeRustlsConnect, origin: String) -> Router {
    let console = Arc::new(Console {
        db,
        tls,
        origin,
        slots: Semaphore::new(4),
        settings: Mutex::new(None),
        gate: Mutex::new(AddressGate::default()),
    });
    Router::new()
        .route("/settings/{key}/check", post(respond))
        .fallback_service(get(respond).with_state(console.clone()))
        .with_state(console)
        .layer(middleware::from_fn(console_headers))
}

pub async fn protected_headers(req: Request, next: Next) -> Response {
    let mut response = console_headers(req, next).await;
    response.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        header::HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    response
}

async fn console_headers(req: Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    if headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v == "application/json")
    {
        headers.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/json; charset=utf-8"),
        );
    }
    for (name, value) in [
        ("cache-control", "no-store"),
        ("x-robots-tag", "noindex, nofollow"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none';base-uri 'self';font-src 'self' https: data:;form-action 'self';frame-ancestors 'none';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests",
        ),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        ("origin-agent-cluster", "?1"),
        ("referrer-policy", "no-referrer"),
        (
            "strict-transport-security",
            "max-age=31536000; includeSubDomains",
        ),
        ("x-dns-prefetch-control", "off"),
        ("x-download-options", "noopen"),
        ("x-frame-options", "SAMEORIGIN"),
        ("x-permitted-cross-domain-policies", "none"),
        ("x-xss-protection", "0"),
    ] {
        headers.insert(name, header::HeaderValue::from_static(value));
    }
    response
}
