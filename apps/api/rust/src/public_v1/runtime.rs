//! Default-off public runtime with admitted, CA-pinned reader connections, and with a pool of the role that writes an
//! account's rows when one is named. Without it every operation of an account answers 501.
use std::{
    env,
    fs::{File, symlink_metadata},
    future::IntoFuture,
    io::{Read, Write as _},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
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
    sync::{Mutex, MutexGuard, watch},
    task::JoinHandle,
    time::{sleep, timeout},
};
use tokio_postgres::{Client as Connection, Config, Transaction, config::SslMode};
use tokio_postgres_rustls::MakeRustlsConnect;

use super::{
    Accounts, Client, Privy, REFUSE_FILTERING, REQUEST_LIMIT, ReadError, SET_READ_ONLY,
    SET_STATEMENT_TIMEOUT, Store, Turnstile, Vendor, routes, serve, settings::Settings, web_origin,
};

const CONNECT_LIMIT: Duration = Duration::from_secs(2);
const RECONNECT_DELAY: Duration = Duration::from_secs(1);
const MAX_CA_BYTES: u64 = 64 * 1024;
const MAX_PASSWORD_BYTES: u64 = 4 * 1024;
const PRIVILEGES: &str = include_str!("reader_privileges.sql");
const READERS: usize = 10;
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
    DrainTimedOut,
}

impl StartupError {
    pub fn label(&self) -> &'static str {
        match self {
            Self::InvalidSettings => "invalid public runtime settings",
            Self::ReaderUnavailable => "verified readonly database unavailable",
            Self::WriterUnavailable => "verified account database unavailable",
            Self::ListenFailed => "listener unavailable",
            Self::DrainTimedOut => "stopped with answers unsent",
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
    connections: Arc<[Mutex<Connection>]>,
    /// Whose turn it is to be waited for when all are taken.
    turn: Arc<AtomicUsize>,
    user: Arc<str>,
    database: Arc<str>,
}

impl Reader {
    /// An open connection no other read holds, else the next one to be free of those taken in turn. A connection that has
    /// ended is passed over: it fails at once, so it would always be free and take every read until it is replaced.
    pub(super) async fn connection(&self) -> MutexGuard<'_, Connection> {
        let free = self.connections.iter().find_map(|one| {
            let connection = one.try_lock().ok()?;
            (!connection.is_closed()).then_some(connection)
        });
        if let Some(connection) = free {
            return connection;
        }
        let count = self.connections.len();
        let turn = self.turn.fetch_add(1, Ordering::Relaxed) % count;
        for step in 0..count {
            let connection = self.connections[(turn + step) % count].lock().await;
            if !connection.is_closed() {
                return connection;
            }
        }
        // All have ended: the read fails and says so.
        self.connections[turn].lock().await
    }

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
        let mut client = self.connection().await;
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

    /// Replaces the connection `at` whenever it ends.
    async fn maintain(self: Arc<Self>, reader: Reader, at: usize, mut driver: JoinHandle<()>) {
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
                *reader.connections[at].lock().await = candidate;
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
    let connector = Arc::new(Connector {
        config,
        tls: MakeRustlsConnect::new(tls),
    });
    let (mut connections, mut drivers) = (Vec::new(), Vec::new());
    for _ in 0..READERS {
        let (connection, driver) = connector.open().await?;
        connections.push(Mutex::new(connection));
        drivers.push(driver);
    }
    let reader = Reader {
        connections: connections.into(),
        turn: Arc::default(),
        user: user.into(),
        database: database.name.as_str().into(),
    };
    if !ready(&reader).await {
        return Err(StartupError::ReaderUnavailable);
    }
    for (at, driver) in drivers.into_iter().enumerate() {
        tokio::spawn(Arc::clone(&connector).maintain(reader.clone(), at, driver));
    }
    Ok(reader)
}

/// The pool that reads and writes an account's rows. Its certificate and host name are verified against the same CA as
/// the reader's. `sqlx` also trusts the public roots of the operating system, which calls to the vendor need, so this is no
/// pin: a public certificate for the database's name would pass.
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

/// What the private listener tells a supervisor.
#[derive(Clone)]
struct Probe {
    reader: Reader,
    writer: Option<PgPool>,
    is_draining: Arc<AtomicBool>,
}

async fn readiness(extract::State(probe): extract::State<Probe>) -> Response {
    let writes = async {
        let Some(writer) = &probe.writer else {
            return true;
        };
        let answer = sqlx::query("SELECT 1").execute(writer);
        matches!(timeout(REQUEST_LIMIT, answer).await, Ok(Ok(_)))
    };
    let is_ready =
        !probe.is_draining.load(Ordering::Acquire) && ready(&probe.reader).await && writes.await;
    health(if is_ready {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    })
}

/// An address to listen on, by the variables of its host and port.
fn listen_on(host: (&str, IpAddr), port: (&str, Option<u16>)) -> Result<SocketAddr, StartupError> {
    let host = match optional(host.0)? {
        Some(text) => text.parse().map_err(|_| StartupError::InvalidSettings)?,
        None => host.1,
    };
    let port = match (optional(port.0)?, port.1) {
        (Some(text), _) => text.parse().map_err(|_| StartupError::InvalidSettings)?,
        (None, Some(port)) => port,
        (None, None) => return Err(StartupError::InvalidSettings),
    };
    Ok(SocketAddr::new(host, port))
}

const HEALTH_PORT: (&str, Option<u16>) = ("HEALTH_PORT", Some(8081));

async fn listener(name: &str, address: SocketAddr) -> Result<TcpListener, StartupError> {
    let listener = TcpListener::bind(address)
        .await
        .map_err(|_| StartupError::ListenFailed)?;
    let address = listener
        .local_addr()
        .map_err(|_| StartupError::ListenFailed)?;
    println!("invictus-api {name} listener {address}");
    Ok(listener)
}

/// Resolves when the process is asked to stop. It listens from the call, not from the first poll: a process that is
/// stopped while it starts ends as one that serves.
fn asked_to_stop() -> Result<impl Future<Output = ()>, StartupError> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let on = |kind| signal(kind).map_err(|_| StartupError::InvalidSettings);
        let mut term = on(SignalKind::terminate())?;
        let mut interrupt = on(SignalKind::interrupt())?;
        Ok(async move {
            tokio::select! {
                _ = term.recv() => {}
                _ = interrupt.recv() => {}
            }
        })
    }
    #[cfg(windows)]
    {
        let mut interrupt =
            tokio::signal::windows::ctrl_c().map_err(|_| StartupError::InvalidSettings)?;
        Ok(async move {
            interrupt.recv().await;
        })
    }
}

/// Whether the process that runs in this container is ready: its image has no other program to ask with.
pub fn is_ready() -> bool {
    let ask = || -> Option<bool> {
        let address = listen_on(("", Ipv4Addr::LOCALHOST.into()), HEALTH_PORT).ok()?;
        let mut stream = TcpStream::connect_timeout(&address, REQUEST_LIMIT).ok()?;
        stream.set_read_timeout(Some(REQUEST_LIMIT)).ok()?;
        stream
            .write_all(b"GET /readyz HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n")
            .ok()?;
        let mut status = [0; 12];
        stream.read_exact(&mut status).ok()?;
        Some(status == *b"HTTP/1.1 204")
    };
    ask() == Some(true)
}

/// Serves until the process is asked to stop: then it is no longer ready, takes no new connection and ends once every
/// answer it has begun is sent, or `api.runtime.drainTimeoutMs` has passed.
pub async fn run() -> Result<(), StartupError> {
    let asked_to_stop = asked_to_stop()?;
    let loopback = Ipv4Addr::LOCALHOST.into();
    let public = listen_on(
        ("INVICTUS_PUBLIC_HOST", loopback),
        ("INVICTUS_PUBLIC_PORT", None),
    )?;
    let private = listen_on(("HEALTH_HOST", Ipv4Addr::UNSPECIFIED.into()), HEALTH_PORT)?;
    let origin =
        web_origin(&value("INVICTUS_PUBLIC_WEB_ORIGIN")?).ok_or(StartupError::InvalidSettings)?;
    let database = Database::named()?;
    let reader = connect(&database).await?;
    let store = Store::Pinned(reader.clone());
    let (accounts, proxies) = match optional("INVICTUS_PUBLIC_WRITER_USER")? {
        Some(user) => {
            // Without the proxy's word every client would be the proxy.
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
    let probe = Probe {
        reader,
        writer: accounts.as_ref().map(|accounts| accounts.writer.clone()),
        is_draining: Arc::default(),
    };
    let is_draining = Arc::clone(&probe.is_draining);
    let probes = Router::new()
        .route("/livez", get(|| async { health(StatusCode::NO_CONTENT) }))
        .route("/readyz", get(readiness))
        .with_state(probe);
    let hub = super::live::Hub::start(
        optional("REDIS_URL")?,
        optional("INVICTUS_ENV")?,
        Arc::clone(&settings),
        is_draining.clone(),
    );
    let app = serve(routes(), store, Arc::clone(&settings), origin, accounts)
        .map_err(|_| StartupError::InvalidSettings)?
        .layer(axum::Extension(hub))
        .layer(from_fn_with_state(proxies, identify))
        .into_make_service_with_connect_info::<SocketAddr>();
    let private = axum::serve(listener("private", private).await?, probes);
    let (stop, mut stopping) = watch::channel(());
    let public = axum::serve(listener("public", public).await?, app)
        .with_graceful_shutdown(async move {
            let _ = stopping.changed().await;
        })
        .into_future();
    let private = private.into_future();
    tokio::pin!(public, private);
    tokio::select! {
        _ = &mut public => return Err(StartupError::ListenFailed),
        _ = &mut private => return Err(StartupError::ListenFailed),
        () = asked_to_stop => {}
    }
    is_draining.store(true, Ordering::Release);
    stop.send_replace(());
    let limit = Duration::from_millis(settings.now().runtime.drain_timeout_ms.into());
    tokio::select! {
        drained = timeout(limit, public) => {
            drained.map_err(|_| StartupError::DrainTimedOut)?.map_err(|_| StartupError::ListenFailed)
        }
        _ = &mut private => Err(StartupError::ListenFailed),
    }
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
