//! Loopback-only equivalent of the Console's health endpoints, not its admin listener.
use std::{
    env,
    fs::File,
    io::Read,
    net::{IpAddr, Ipv4Addr},
    path::Path,
    process::ExitCode,
    sync::Arc,
    time::Duration,
};

use axum::{
    Json, Router,
    extract::State,
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use rustls::{
    ClientConfig, RootCertStore,
    pki_types::{CertificateDer, ServerName, pem::PemObject},
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::{net::TcpListener, sync::Semaphore, time::timeout};
use tokio_postgres::{Config, config::SslMode};
use tokio_postgres_rustls::MakeRustlsConnect;

const DEADLINE: Duration = Duration::from_secs(2);

fn required(key: &str) -> Option<String> {
    env::var(key).ok().filter(|value| !value.is_empty())
}

fn file(path: &str, limit: u64) -> Option<Vec<u8>> {
    let path = Path::new(path);
    if !path.is_absolute() || !path.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let opened = File::open(path).ok()?;
    if !opened.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    opened.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (!bytes.is_empty() && u64::try_from(bytes.len()).ok()? <= limit).then_some(bytes)
}

struct Probe {
    db: Config,
    tls: MakeRustlsConnect,
    permit: Semaphore,
}

impl Probe {
    #[allow(
        deprecated,
        reason = "Use the workspace's currently pinned Rustls ring provider."
    )]
    fn from_env() -> Option<Self> {
        let host = required("INVICTUS_CONSOLE_DB_HOST")?;
        if host.ends_with('.') || ServerName::try_from(host.as_str()).is_err() {
            return None;
        }
        // Require a separately reviewed target address; TLS verifies the configured server name.
        let addr: IpAddr = required("INVICTUS_CONSOLE_DB_ADDR")?.parse().ok()?;
        let port = required("INVICTUS_CONSOLE_DB_PORT")?.parse().ok()?;
        if port == 0 {
            return None;
        }
        let password = file(&required("INVICTUS_CONSOLE_DB_PASSWORD_FILE")?, 4096)?;
        let password = password.strip_suffix(b"\n").unwrap_or(&password);
        if password.is_empty() || password.iter().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
            return None;
        }
        let pem = file(&required("INVICTUS_CONSOLE_DB_CA_FILE")?, 65536)?;
        let expected = required("INVICTUS_CONSOLE_DB_CA_SHA256")?;
        let digest = Sha256::digest(&pem);
        let digest_hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        if digest_hex != expected {
            return None;
        }
        let mut certs = CertificateDer::pem_slice_iter(&pem);
        let ca = certs.next()?.ok()?;
        if certs.next().is_some() {
            return None;
        }
        let mut roots = RootCertStore::empty();
        roots.add(ca).ok()?;
        let tls =
            ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .ok()?
                .with_root_certificates(roots)
                .with_no_client_auth();
        let mut db = Config::new();
        db.host(&host)
            .hostaddr(addr)
            .port(port)
            .user(&required("INVICTUS_CONSOLE_DB_USER")?)
            .dbname(&required("INVICTUS_CONSOLE_DB_NAME")?)
            .password(password)
            .options("-c default_transaction_read_only=on -c statement_timeout=1000")
            .connect_timeout(DEADLINE)
            .ssl_mode(SslMode::Require);
        Some(Self {
            db,
            tls: MakeRustlsConnect::new(tls),
            permit: Semaphore::new(1),
        })
    }

    async fn ready(&self) -> bool {
        let Ok(_permit) = self.permit.try_acquire() else {
            return false;
        };
        let checked = timeout(DEADLINE, async {
            let (db, driver) = self.db.connect(self.tls.clone()).await?;
            // Poll the driver in the same future: the deadline also drops the socket.
            tokio::select! {
                result = db.query_one("SELECT 1", &[]) => result?.try_get::<_, i32>(0).map(|value| value == 1),
                result = driver => result.map(|()| false),
            }
        })
        .await;
        matches!(checked, Ok(Ok(true)))
    }
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
}

fn health(ready: bool) -> impl IntoResponse {
    let (code, status) = if ready {
        (StatusCode::OK, "ok")
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, "unavailable")
    };
    (code, Json(Health { status }))
}

async fn protected_headers(req: axum::extract::Request, next: Next) -> Response {
    let mut response = next.run(req).await;
    let headers = response.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        ("x-robots-tag", "noindex, nofollow"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none'; frame-ancestors 'none'",
        ),
    ] {
        headers.insert(name, header::HeaderValue::from_static(value));
    }
    response
}

async fn serve() -> Option<()> {
    let port: u16 = required("INVICTUS_CONSOLE_PROBE_PORT")?.parse().ok()?;
    let probe = Arc::new(Probe::from_env()?);
    // Enforce actual loopback, independent of forwarded headers or container network trust.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await.ok()?;
    println!("invictus-console-probes {}", listener.local_addr().ok()?);
    let router = Router::new()
        .route("/livez", get(|| async { health(true) }))
        .route(
            "/readyz",
            get(|State(probe): State<Arc<Probe>>| async move { health(probe.ready().await) }),
        )
        .with_state(probe)
        .layer(middleware::from_fn(protected_headers));
    axum::serve(listener, router).await.ok()
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    if serve().await.is_some() {
        ExitCode::SUCCESS
    } else {
        eprintln!("invictus-console-probes: startup failed");
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod session_postgres;
