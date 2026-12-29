//! Default-off public runtime with one admitted, CA-pinned reader connection.
use std::{
    env,
    fs::{File, symlink_metadata},
    io::Read,
    net::{IpAddr, Ipv4Addr},
    path::Path,
    sync::Arc,
    time::Duration,
};

use axum::{
    extract,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use rustls::{
    ClientConfig, RootCertStore,
    crypto::aws_lc_rs,
    pki_types::{CertificateDer, ServerName, pem::PemObject},
};
use sha2::{Digest, Sha256};
use tokio::{
    net::TcpListener,
    sync::Mutex,
    task::JoinHandle,
    time::{sleep, timeout},
};
use tokio_postgres::{Client, Config, Transaction, config::SslMode};
use tokio_postgres_rustls::MakeRustlsConnect;

use super::{
    REFUSE_FILTERING, REQUEST_LIMIT, ReadError, SET_READ_ONLY, SET_STATEMENT_TIMEOUT, State, Store,
    routes, serve, settings::Settings, web_origin,
};

const CONNECT_LIMIT: Duration = Duration::from_secs(2);
const RECONNECT_DELAY: Duration = Duration::from_secs(1);
const MAX_CA_BYTES: u64 = 64 * 1024;
const MAX_PASSWORD_BYTES: u64 = 4 * 1024;
const PRIVILEGES: &str = include_str!("reader_privileges.sql");

#[derive(Debug)]
pub enum StartupError {
    InvalidSettings,
    ReaderUnavailable,
    ListenFailed,
}

impl StartupError {
    pub fn label(&self) -> &'static str {
        match self {
            Self::InvalidSettings => "invalid public runtime settings",
            Self::ReaderUnavailable => "verified readonly database unavailable",
            Self::ListenFailed => "public loopback listener unavailable",
        }
    }
}

impl From<tokio_postgres::Error> for ReadError {
    fn from(error: tokio_postgres::Error) -> Self {
        if error
            .code()
            .is_some_and(|state| state.code().starts_with("22"))
        {
            Self::RefusedValue
        } else {
            Self::Unavailable
        }
    }
}

#[derive(Clone)]
pub(super) struct Reader {
    pub(super) client: Arc<Mutex<Client>>,
    user: Arc<str>,
    database: Arc<str>,
}

impl Reader {
    pub(super) async fn transaction<'a>(
        &self,
        client: &'a mut Client,
    ) -> Result<Transaction<'a>, ReadError> {
        let tx = client.transaction().await?;
        tx.batch_execute(SET_READ_ONLY).await?;
        tx.batch_execute(SET_STATEMENT_TIMEOUT).await?;
        tx.batch_execute(REFUSE_FILTERING).await?;
        let permitted: bool = tx
            .query_one(PRIVILEGES, &[&&*self.user, &&*self.database])
            .await?
            .try_get(0)?;
        if !permitted {
            return Err(ReadError::Unavailable);
        }
        Ok(tx)
    }

    async fn ready(&self) -> Result<(), ReadError> {
        let mut client = self.client.lock().await;
        self.check(&mut client).await
    }

    async fn check(&self, client: &mut Client) -> Result<(), ReadError> {
        self.transaction(client).await?.commit().await?;
        Ok(())
    }
}

fn value(name: &str) -> Result<String, StartupError> {
    env::var(name)
        .ok()
        .filter(|text| !text.is_empty())
        .ok_or(StartupError::InvalidSettings)
}

fn digest(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64
        || !text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let mut out = [0; 32];
    for (index, item) in out.iter_mut().enumerate() {
        *item = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn read_regular(path: &Path, max: u64) -> Option<Vec<u8>> {
    if !path.is_absolute() || !symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let file = File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut data = Vec::new();
    file.take(max + 1).read_to_end(&mut data).ok()?;
    (!data.is_empty() && u64::try_from(data.len()).ok()? <= max).then_some(data)
}

fn approved_roots(pem: &[u8], expected: [u8; 32]) -> Option<RootCertStore> {
    if Sha256::digest(pem)[..] != expected {
        return None;
    }
    let mut certs = CertificateDer::pem_slice_iter(pem);
    let only = certs.next()?.ok()?;
    if certs.next().is_some() {
        return None;
    }
    let mut roots = RootCertStore::empty();
    roots.add(only).ok()?;
    Some(roots)
}

fn pg_name(text: &str) -> bool {
    (1..=63).contains(&text.len())
        && text
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b == b'_')
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

struct Connector {
    config: Config,
    tls: MakeRustlsConnect,
}

impl Connector {
    async fn open(&self) -> Result<(Client, JoinHandle<()>), StartupError> {
        let (client, driver) = timeout(CONNECT_LIMIT, self.config.connect(self.tls.clone()))
            .await
            .map_err(|_| StartupError::ReaderUnavailable)?
            .map_err(|_| StartupError::ReaderUnavailable)?;
        Ok((
            client,
            tokio::spawn(async move {
                let _ = driver.await;
            }),
        ))
    }

    async fn maintain(self, reader: Reader, mut driver: JoinHandle<()>) {
        loop {
            let _ = driver.await;
            // One retry loop owns replacement; requests neither wait for nor initiate retries.
            loop {
                sleep(RECONNECT_DELAY).await;
                let Ok((mut candidate, candidate_driver)) = self.open().await else {
                    continue;
                };
                if !matches!(
                    timeout(REQUEST_LIMIT, reader.check(&mut candidate)).await,
                    Ok(Ok(()))
                ) {
                    drop(candidate);
                    candidate_driver.abort();
                    continue;
                }
                *reader.client.lock().await = candidate;
                driver = candidate_driver;
                break;
            }
        }
    }
}

async fn connect() -> Result<Reader, StartupError> {
    let host = value("INVICTUS_PUBLIC_DB_HOST")?;
    if host.ends_with('.') || ServerName::try_from(host.as_str()).is_err() {
        return Err(StartupError::InvalidSettings);
    }
    let addr: Option<IpAddr> = match env::var("INVICTUS_PUBLIC_DB_HOSTADDR") {
        Ok(raw) => Some(raw.parse().map_err(|_| StartupError::InvalidSettings)?),
        Err(env::VarError::NotPresent) => None,
        Err(_) => return Err(StartupError::InvalidSettings),
    };
    let port: u16 = value("INVICTUS_PUBLIC_DB_PORT")?
        .parse()
        .ok()
        .filter(|&value| value != 0)
        .ok_or(StartupError::InvalidSettings)?;
    let user = value("INVICTUS_PUBLIC_DB_USER")?;
    let database = value("INVICTUS_PUBLIC_DB_DATABASE")?;
    if !pg_name(&user) || !pg_name(&database) {
        return Err(StartupError::InvalidSettings);
    }

    let file = value("INVICTUS_PUBLIC_DB_PASSWORD_FILE")?;
    let password =
        read_regular(Path::new(&file), MAX_PASSWORD_BYTES).ok_or(StartupError::InvalidSettings)?;
    let password = password.strip_suffix(b"\n").unwrap_or(&password);
    if password.is_empty() || password.iter().any(|&b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err(StartupError::InvalidSettings);
    }
    let file = value("INVICTUS_PUBLIC_DB_CA_FILE")?;
    let pem = read_regular(Path::new(&file), MAX_CA_BYTES).ok_or(StartupError::InvalidSettings)?;
    let expected =
        digest(&value("INVICTUS_PUBLIC_DB_CA_SHA256")?).ok_or(StartupError::InvalidSettings)?;
    let roots = approved_roots(&pem, expected).ok_or(StartupError::InvalidSettings)?;
    let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|_| StartupError::InvalidSettings)?
        .with_root_certificates(roots)
        .with_no_client_auth();

    let mut config = Config::new();
    config
        .host(&host)
        .port(port)
        .user(&user)
        .dbname(&database)
        .password(password)
        .connect_timeout(CONNECT_LIMIT)
        .ssl_mode(SslMode::Require);
    if let Some(addr) = addr {
        config.hostaddr(addr);
    }
    let connector = Connector {
        config,
        tls: MakeRustlsConnect::new(tls),
    };
    let (client, driver) = connector.open().await?;
    let reader = Reader {
        client: Arc::new(Mutex::new(client)),
        user: user.into(),
        database: database.into(),
    };
    if !ready(&reader).await {
        driver.abort();
        return Err(StartupError::ReaderUnavailable);
    }
    tokio::spawn(connector.maintain(reader.clone(), driver));
    Ok(reader)
}

async fn ready(reader: &Reader) -> bool {
    matches!(timeout(REQUEST_LIMIT, reader.ready()).await, Ok(Ok(())))
}

fn health(status: StatusCode) -> Response {
    let mut response = status.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn readiness(extract::State(state): extract::State<State>) -> Response {
    let admitted = match state.store {
        Store::Pinned(reader) => ready(&reader).await,
        Store::Sqlx(_) => false,
    };
    health(if admitted {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    })
}

/// Construct the feature-gated local ingress. Deployments must review their own edge/routing.
pub async fn run() -> Result<(), StartupError> {
    let port: u16 = value("INVICTUS_PUBLIC_PORT")?
        .parse()
        .map_err(|_| StartupError::InvalidSettings)?;
    let origin =
        web_origin(&value("INVICTUS_PUBLIC_WEB_ORIGIN")?).ok_or(StartupError::InvalidSettings)?;
    let store = Store::Pinned(connect().await?);
    let settings = Settings::kept(store.clone())
        .await
        .map_err(|_| StartupError::ReaderUnavailable)?;
    let probed = routes()
        .route("/livez", get(|| async { health(StatusCode::NO_CONTENT) }))
        .route("/readyz", get(readiness));
    let app =
        serve(probed, store, settings, origin, None).map_err(|_| StartupError::InvalidSettings)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|_| StartupError::ListenFailed)?;
    let address = listener
        .local_addr()
        .map_err(|_| StartupError::ListenFailed)?;
    println!("invictus-api public listener {address}");
    axum::serve(listener, app)
        .await
        .map_err(|_| StartupError::ListenFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_digest_and_even_digest_pinned_non_certificate_fail_closed() {
        assert_eq!(digest(&"ab".repeat(32)), Some([0xab; 32]));
        assert!(digest(&"AB".repeat(32)).is_none());
        assert!(digest("00").is_none());
        let not_pem = b"fixture non-certificate";
        let correct: [u8; 32] = Sha256::digest(not_pem).into();
        assert!(approved_roots(not_pem, correct).is_none());
        assert!(approved_roots(not_pem, [0; 32]).is_none());
    }
}
