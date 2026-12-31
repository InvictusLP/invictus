//! Opt-in local dispatch entrypoint. This is not a periodic worker or an effect consumer.
use std::{
    env,
    fs::{File, symlink_metadata},
    io::Read,
    net::Ipv4Addr,
    num::NonZeroU8,
    path::Path,
    time::Duration,
};

use sha2::{Digest, Sha256};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgSslMode};

use crate::intake::{DrainResult, DrainStop, Intake};

const ADMISSION_LIMIT: Duration = Duration::from_secs(7);
const DRAIN_LIMIT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Mode {
    Check,
    Once(NonZeroU8),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Failure {
    Arguments,
    Settings,
    Unavailable,
    Unconfirmed,
}

impl Failure {
    pub const fn status(self) -> u8 {
        match self {
            Self::Arguments | Self::Settings => 2,
            Self::Unavailable | Self::Unconfirmed => 1,
        }
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Arguments => "expected --check or --once N (1..32)",
            Self::Settings => "invalid fixture connection settings",
            Self::Unavailable => "dispatch prerequisites unavailable",
            Self::Unconfirmed => "dispatch not confirmed; earlier receipts may have committed",
        })
    }
}

pub enum Report {
    Ready,
    Pass(DrainResult),
}

impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Ready => f.write_str("ready"),
            Self::Pass(pass) => {
                let stop = match pass.stop {
                    DrainStop::Empty => "empty",
                    DrainStop::Retry => "retry",
                    DrainStop::Budget => "budget",
                    DrainStop::Cancelled => "cancelled",
                };
                write!(f, "committed={} stop={stop}", pass.committed)
            }
        }
    }
}

fn mode(args: &[String]) -> Result<Mode, Failure> {
    match args {
        [check] if check == "--check" => Ok(Mode::Check),
        [once, count] if once == "--once" => {
            let budget = count
                .parse::<NonZeroU8>()
                .ok()
                .filter(|n| n.get() <= 32)
                .filter(|n| n.to_string() == *count)
                .ok_or(Failure::Arguments)?;
            Ok(Mode::Once(budget))
        }
        _ => Err(Failure::Arguments),
    }
}

pub(crate) fn setting(key: &str) -> Result<String, Failure> {
    env::var(key)
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or(Failure::Settings)
}

pub(crate) fn regular(key: &str, max: u64) -> Result<Vec<u8>, Failure> {
    let path = setting(key)?;
    let path = Path::new(&path);
    if !path.is_absolute() || !symlink_metadata(path).is_ok_and(|m| m.is_file()) {
        return Err(Failure::Settings);
    }
    let file = File::open(path).map_err(|_| Failure::Settings)?;
    if !file.metadata().is_ok_and(|m| m.is_file()) {
        return Err(Failure::Settings);
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Failure::Settings)?;
    if bytes.is_empty() || u64::try_from(bytes.len()).map_or(true, |n| n > max) {
        return Err(Failure::Settings);
    }
    Ok(bytes)
}

pub(crate) fn pg_name(name: &str) -> bool {
    (1..=63).contains(&name.len())
        && name
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b == b'_')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn fixture_name(host: &str) -> bool {
    host.ends_with(".invictus.test")
        && host.len() <= 253
        && host.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

fn pin_matches(ca: &[u8], pin: &str) -> bool {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    pin.len() == 64
        && Sha256::digest(ca)
            .iter()
            .zip(pin.as_bytes().chunks_exact(2))
            .all(|(&byte, pair)| pair == [HEX[usize::from(byte >> 4)], HEX[usize::from(byte & 15)]])
}

struct Settings {
    options: PgConnectOptions,
    database: String,
    role: String,
    legacy: String,
}

fn settings() -> Result<Settings, Failure> {
    // SQLx's no-pgpass constructor still accepts libpq env. The fixture launcher never does.
    if env::vars_os().any(|(name, _)| {
        let name = name.as_encoded_bytes();
        name.starts_with(b"PG") || matches!(name, b"SSL_CERT_FILE" | b"SSL_CERT_DIR")
    }) {
        return Err(Failure::Settings);
    }
    let host = setting("INVICTUS_DISPATCH_DB_HOST")?;
    let port = setting("INVICTUS_DISPATCH_DB_PORT")?
        .parse::<u16>()
        .ok()
        .filter(|n| *n != 0)
        .ok_or(Failure::Settings)?;
    let database = setting("INVICTUS_DISPATCH_DB_DATABASE")?;
    let role = setting("INVICTUS_DISPATCH_DB_USER")?;
    let legacy = setting("INVICTUS_DISPATCH_LEGACY_ROLE")?;
    if !fixture_name(&host)
        || legacy != "worker"
        || role == legacy
        || !pg_name(&database)
        || !pg_name(&role)
    {
        return Err(Failure::Settings);
    }

    let password = regular("INVICTUS_DISPATCH_DB_PASSWORD_FILE", 4096)?;
    let password = password.strip_suffix(b"\n").unwrap_or(&password);
    if password.is_empty() || password.iter().any(|&b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err(Failure::Settings);
    }
    let password = std::str::from_utf8(password).map_err(|_| Failure::Settings)?;
    let ca = regular("INVICTUS_DISPATCH_DB_CA_FILE", 65536)?;
    if !pin_matches(&ca, &setting("INVICTUS_DISPATCH_DB_CA_SHA256")?) {
        return Err(Failure::Settings);
    }

    // SQLx validates the fixture hostname with native roots plus this digest-checked
    // CA, not an exclusive pin. TCP remains numeric IPv4 loopback.
    let options = PgConnectOptions::new_without_pgpass()
        .host(&host)
        .hostaddr(Ipv4Addr::LOCALHOST)
        .port(port)
        .database(&database)
        .username(&role)
        .password(password)
        .ssl_mode(PgSslMode::VerifyFull)
        .ssl_root_cert_from_pem(ca)
        .application_name("invictus-dispatch-once");
    Ok(Settings {
        options,
        database,
        role,
        legacy,
    })
}

pub async fn run() -> Result<Report, Failure> {
    let args: Vec<_> = env::args_os()
        .skip(1)
        .map(|arg| arg.into_string().map_err(|_| Failure::Arguments))
        .collect::<Result<_, _>>()?;
    let mode = mode(&args)?;
    let settings = settings()?;
    let intake = tokio::time::timeout(ADMISSION_LIMIT, async {
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(settings.options)
            .await
            .map_err(|_| Failure::Unavailable)?;
        let intake = Intake::new(pool, &settings.database, &settings.role, &settings.legacy)
            .map_err(|_| Failure::Settings)?
            .with_strict_dispatch();
        intake
            .check_readiness()
            .await
            .map_err(|_| Failure::Unavailable)?;
        Ok::<_, Failure>(intake)
    })
    .await
    .map_err(|_| Failure::Unavailable)??;
    match mode {
        Mode::Check => Ok(Report::Ready),
        Mode::Once(budget) => tokio::time::timeout(DRAIN_LIMIT, intake.drain(budget))
            .await
            .map_err(|_| Failure::Unconfirmed)?
            .map(Report::Pass)
            .map_err(|_| Failure::Unconfirmed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_canonical_bounded_arguments_are_admitted() {
        let parse = |a: &[&str]| mode(&a.iter().map(ToString::to_string).collect::<Vec<_>>());
        assert_eq!(parse(&["--check"]), Ok(Mode::Check));
        for n in [1, 32] {
            assert_eq!(
                parse(&["--once", &n.to_string()]),
                Ok(Mode::Once(NonZeroU8::new(n).unwrap()))
            );
        }
        for args in [
            vec![],
            vec!["--once"],
            vec!["--check", "1"],
            vec!["--once", "+1"],
            vec!["--once", "01"],
            vec!["--once", "0"],
            vec!["--once", "33"],
        ] {
            assert_eq!(parse(&args), Err(Failure::Arguments));
        }
    }

    #[test]
    fn validates_fixture_hostname_role_and_database_grammar() {
        assert!(fixture_name("worker-db.invictus.test"));
        assert!(pg_name("fixture_01"));
        for name in [
            "127.0.0.1",
            "invictus.test",
            "worker-db.invictus.test.",
            "worker.invictus.test.com",
            "BAD.invictus.test",
            "bad-.invictus.test",
            "worker..invictus.test",
            "/tmp",
        ] {
            assert!(!fixture_name(name));
        }
        for name in ["", "9role", "Worker", "api-role", "foo/bar", "foo\0"] {
            assert!(!pg_name(name));
        }
    }

    #[test]
    fn report_does_not_turn_budget_or_pending_into_successful_completion() {
        assert_eq!(Report::Ready.to_string(), "ready");
        for (stop, expected) in [
            (DrainStop::Budget, "budget"),
            (DrainStop::Retry, "retry"),
            (DrainStop::Empty, "empty"),
            (DrainStop::Cancelled, "cancelled"),
        ] {
            assert_eq!(
                Report::Pass(DrainResult { committed: 2, stop }).to_string(),
                format!("committed=2 stop={expected}")
            );
        }
        assert_eq!(Failure::Arguments.status(), 2);
        assert_eq!(Failure::Settings.status(), 2);
        assert_eq!(Failure::Unavailable.status(), 1);
        assert_eq!(Failure::Unconfirmed.status(), 1);
    }
}
