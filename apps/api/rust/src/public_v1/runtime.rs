//! Default-off public runtime with one admitted, CA-pinned reader connection, and with a pool of the role that writes an
//! account's rows when one is named. Without it every operation of an account answers 501.
use std::{
    env,
    fs::{File, symlink_metadata},
    io::Read,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::Path,
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{self, ConnectInfo, Request},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::get,
};
use rustls::{
    ClientConfig, RootCertStore,
    crypto::aws_lc_rs,
    pki_types::{CertificateDer, ServerName, pem::PemObject},
};
use sha2::{Digest, Sha256};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use tokio::{
    net::TcpListener,
    sync::Mutex,
    task::JoinHandle,
    time::{sleep, timeout},
};
use tokio_postgres::{Client as Connection, Config, Transaction, config::SslMode};
use tokio_postgres_rustls::MakeRustlsConnect;

use super::{
    Accounts, Client, Privy, REFUSE_FILTERING, REQUEST_LIMIT, ReadError, SET_READ_ONLY,
    SET_STATEMENT_TIMEOUT, State, Store, Turnstile, Vendor, routes, serve, settings::Settings,
    web_origin,
};

const CONNECT_LIMIT: Duration = Duration::from_secs(2);
const RECONNECT_DELAY: Duration = Duration::from_secs(1);
const MAX_CA_BYTES: u64 = 64 * 1024;
const MAX_PASSWORD_BYTES: u64 = 4 * 1024;
const PRIVILEGES: &str = include_str!("reader_privileges.sql");
const WRITERS: u32 = 10;
/// A login of its own that is a member of `api` and of nothing else, bound by every row policy, over TLS.
const MAY_WRITE: &str = "
SELECT pg_has_role(r.oid, 'api', 'USAGE') AND r.rolcanlogin AND current_user = session_user
  AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
  AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid AND m.roleid <> 'api'::regrole)
  AND EXISTS (SELECT FROM pg_stat_ssl WHERE pid = pg_backend_pid() AND ssl)
FROM pg_roles r WHERE r.rolname = current_user";

#[derive(Debug)]
pub enum StartupError {
    InvalidSettings,
    ReaderUnavailable,
    WriterUnavailable,
    ListenFailed,
}

impl StartupError {
    pub fn label(&self) -> &'static str {
        match self {
            Self::InvalidSettings => "invalid public runtime settings",
            Self::ReaderUnavailable => "verified readonly database unavailable",
            Self::WriterUnavailable => "verified account database unavailable",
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
    pub(super) client: Arc<Mutex<Connection>>,
    user: Arc<str>,
    database: Arc<str>,
}

impl Reader {
    pub(super) async fn transaction<'a>(
        &self,
        client: &'a mut Connection,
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

    async fn check(&self, client: &mut Connection) -> Result<(), ReadError> {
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

/// `value`, for one that may be left out: unset and empty are the same.
fn optional(name: &str) -> Result<Option<String>, StartupError> {
    match env::var(name) {
        Ok(text) => Ok(Some(text).filter(|text| !text.is_empty())),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(StartupError::InvalidSettings),
    }
}

/// The one line of a secret's file.
fn secret(path: &str) -> Result<String, StartupError> {
    let bytes =
        read_regular(Path::new(path), MAX_PASSWORD_BYTES).ok_or(StartupError::InvalidSettings)?;
    let text = String::from_utf8(bytes).map_err(|_| StartupError::InvalidSettings)?;
    let text = text.strip_suffix('\n').unwrap_or(&text);
    if text.is_empty() || text.contains(['\0', '\r', '\n']) {
        return Err(StartupError::InvalidSettings);
    }
    Ok(text.to_owned())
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
    async fn open(&self) -> Result<(Connection, JoinHandle<()>), StartupError> {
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

/// The database both logins connect to, and the CA its certificate must come from.
struct Database {
    host: String,
    addr: Option<IpAddr>,
    port: u16,
    name: String,
    ca: Vec<u8>,
}

struct Login {
    user: String,
    password: String,
}

impl Database {
    fn named() -> Result<Self, StartupError> {
        let host = value("INVICTUS_PUBLIC_DB_HOST")?;
        if host.ends_with('.') || ServerName::try_from(host.as_str()).is_err() {
            return Err(StartupError::InvalidSettings);
        }
        let addr = optional("INVICTUS_PUBLIC_DB_HOSTADDR")?
            .map(|raw| raw.parse().map_err(|_| StartupError::InvalidSettings));
        let port = value("INVICTUS_PUBLIC_DB_PORT")?.parse().ok();
        let file = value("INVICTUS_PUBLIC_DB_CA_FILE")?;
        Ok(Self {
            host,
            addr: addr.transpose()?,
            port: port
                .filter(|&port| port != 0)
                .ok_or(StartupError::InvalidSettings)?,
            name: Some(value("INVICTUS_PUBLIC_DB_DATABASE")?)
                .filter(|name| pg_name(name))
                .ok_or(StartupError::InvalidSettings)?,
            ca: read_regular(Path::new(&file), MAX_CA_BYTES)
                .ok_or(StartupError::InvalidSettings)?,
        })
    }
}

impl Login {
    fn of(user: String, password_file: &str) -> Result<Self, StartupError> {
        if !pg_name(&user) {
            return Err(StartupError::InvalidSettings);
        }
        Ok(Self {
            user,
            password: secret(&value(password_file)?)?,
        })
    }
}

async fn connect(database: &Database) -> Result<Reader, StartupError> {
    let user = value("INVICTUS_PUBLIC_DB_USER")?;
    let Login { user, password } = Login::of(user, "INVICTUS_PUBLIC_DB_PASSWORD_FILE")?;
    let expected =
        digest(&value("INVICTUS_PUBLIC_DB_CA_SHA256")?).ok_or(StartupError::InvalidSettings)?;
    let roots = approved_roots(&database.ca, expected).ok_or(StartupError::InvalidSettings)?;
    let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|_| StartupError::InvalidSettings)?
        .with_root_certificates(roots)
        .with_no_client_auth();

    let mut config = Config::new();
    config
        .host(&database.host)
        .port(database.port)
        .user(&user)
        .dbname(&database.name)
        .password(password)
        .connect_timeout(CONNECT_LIMIT)
        .ssl_mode(SslMode::Require);
    if let Some(addr) = database.addr {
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
        database: database.name.as_str().into(),
    };
    if !ready(&reader).await {
        driver.abort();
        return Err(StartupError::ReaderUnavailable);
    }
    tokio::spawn(connector.maintain(reader.clone(), driver));
    Ok(reader)
}

/// The pool that reads and writes an account's rows. Its certificate and host name are verified against the same CA as
/// the reader's, but `sqlx` also trusts the roots of the operating system: an image should hold none.
async fn writer(database: &Database, user: String) -> Result<PgPool, StartupError> {
    // `sqlx` takes what is not said here from libpq's variables.
    if env::vars_os().any(|(name, _)| name.as_encoded_bytes().starts_with(b"PG")) {
        return Err(StartupError::InvalidSettings);
    }
    let login = Login::of(user, "INVICTUS_PUBLIC_WRITER_PASSWORD_FILE")?;
    let mut options = PgConnectOptions::new_without_pgpass()
        .host(&database.host)
        .port(database.port)
        .username(&login.user)
        .password(&login.password)
        .database(&database.name)
        .ssl_mode(PgSslMode::VerifyFull)
        .ssl_root_cert_from_pem(database.ca.clone())
        .application_name("invictus-api");
    if let Some(addr) = database.addr {
        options = options.hostaddr(addr);
    }
    PgPoolOptions::new()
        .max_connections(WRITERS)
        .acquire_timeout(CONNECT_LIMIT)
        .after_connect(|connection, _| {
            Box::pin(async move {
                let may_write: Option<bool> =
                    sqlx::query_scalar(MAY_WRITE).fetch_one(connection).await?;
                if may_write == Some(true) {
                    return Ok(());
                }
                Err(sqlx::Error::Configuration(
                    "a login that may not write".into(),
                ))
            })
        })
        .connect_with(options)
        .await
        .map_err(|_| StartupError::WriterUnavailable)
}

/// Privy and the challenge, each when it is configured; what needs an absent one answers 503.
fn vendor() -> Result<(Vendor, Option<Turnstile>), StartupError> {
    let secret_of = |name| optional(name)?.map(|path| secret(&path)).transpose();
    let vendor = match (optional("PRIVY_APP_ID")?, optional("PRIVY_JWKS_URL")?) {
        (Some(app), Some(keys)) if keys.starts_with("https://") => {
            Privy::new(app, keys, secret_of("PRIVY_APP_SECRET_FILE")?).vendor()
        }
        (None, None) => Vendor::default(),
        _ => return Err(StartupError::InvalidSettings),
    };
    Ok((
        vendor,
        secret_of("TURNSTILE_SECRET_FILE")?.map(Turnstile::new),
    ))
}

/// The edge proxies whose word on the client's address is taken: exact addresses, never a range or a name.
fn proxies(text: &str) -> Result<Arc<[IpAddr]>, StartupError> {
    let proxies = text.split(',').map(|address| address.trim().parse());
    let proxies: Result<Vec<IpAddr>, _> = proxies.collect();
    proxies
        .map(Into::into)
        .map_err(|_| StartupError::InvalidSettings)
}

/// The client: the peer, or, through a trusted proxy, the nearest address before it that is not one. `None` when a proxy
/// passed on something that is no address.
fn client(peer: IpAddr, headers: &HeaderMap, proxies: &[IpAddr]) -> Option<IpAddr> {
    let mut client = peer.to_canonical();
    let forwarded = headers.get_all("x-forwarded-for").iter();
    let forwarded: Vec<&str> = forwarded
        .flat_map(|value| value.to_str().unwrap_or_default().split(','))
        .collect();
    for address in forwarded.iter().rev() {
        if !proxies.contains(&client) {
            break;
        }
        client = address.trim().parse::<IpAddr>().ok()?.to_canonical();
    }
    Some(client)
}

async fn identify(
    extract::State(proxies): extract::State<Arc<[IpAddr]>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
    next: Next,
) -> Response {
    if let Some(client) = client(peer.ip(), request.headers(), &proxies) {
        request.extensions_mut().insert(Client(client));
    }
    next.run(request).await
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
    let writes = match state.accounts {
        Some(accounts) => {
            let answer = sqlx::query("SELECT 1").execute(&accounts.writer);
            matches!(timeout(REQUEST_LIMIT, answer).await, Ok(Ok(_)))
        }
        None => true,
    };
    health(if admitted && writes {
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
    let database = Database::named()?;
    let store = Store::Pinned(connect(&database).await?);
    let (accounts, proxies) = match optional("INVICTUS_PUBLIC_WRITER_USER")? {
        Some(user) => {
            // The listener is on the loopback, so without the proxy's word every client would be the proxy.
            let proxies = proxies(&value("API_TRUST_PROXY")?)?;
            let (vendor, challenge) = vendor()?;
            let accounts = Accounts {
                writer: writer(&database, user).await?,
                vendor,
                challenges: challenge.map(|challenge| Arc::new(challenge) as _),
            };
            (Some(accounts), proxies)
        }
        None => (None, Arc::default()),
    };
    let settings = Settings::kept(store.clone())
        .await
        .map_err(|_| StartupError::ReaderUnavailable)?;
    let probed = routes()
        .route("/livez", get(|| async { health(StatusCode::NO_CONTENT) }))
        .route("/readyz", get(readiness));
    let app = serve(probed, store, settings, origin, accounts)
        .map_err(|_| StartupError::InvalidSettings)?
        .layer(from_fn_with_state(proxies, identify))
        .into_make_service_with_connect_info::<SocketAddr>();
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
    fn a_client_is_the_nearest_address_that_is_no_proxy_of_ours() {
        let proxies = proxies("127.0.0.1, fd00::5").ok().unwrap();
        for bad in ["", "*", "true", "10.0.0.0/8", "proxy", "127.0.0.1,"] {
            assert!(super::proxies(bad).is_err(), "{bad}");
        }
        for (peer, forwarded, expected) in [
            ("127.0.0.1", vec!["203.0.113.7"], Some("203.0.113.7")),
            // What the caller wrote itself stands before what the proxy saw.
            (
                "127.0.0.1",
                vec!["1.1.1.1, 203.0.113.7"],
                Some("203.0.113.7"),
            ),
            (
                "127.0.0.1",
                vec!["1.1.1.1", "203.0.113.7"],
                Some("203.0.113.7"),
            ),
            (
                "127.0.0.1",
                vec!["203.0.113.7, fd00::5"],
                Some("203.0.113.7"),
            ),
            ("::ffff:127.0.0.1", vec!["2001:db8::1"], Some("2001:db8::1")),
            // Not through a proxy: its word is nothing.
            ("198.51.100.9", vec!["203.0.113.7"], Some("198.51.100.9")),
            ("127.0.0.1", vec![], Some("127.0.0.1")),
            ("127.0.0.1", vec!["unknown"], None),
            ("127.0.0.1", vec![""], None),
        ] {
            let headers = forwarded.iter().map(|value| {
                let name = header::HeaderName::from_static("x-forwarded-for");
                (name, HeaderValue::from_static(value))
            });
            let mut all = HeaderMap::new();
            for (name, value) in headers {
                all.append(name, value);
            }
            let client = client(peer.parse().unwrap(), &all, &proxies);
            assert_eq!(
                client,
                expected.map(|text| text.parse().unwrap()),
                "{peer} {forwarded:?}"
            );
        }
    }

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
