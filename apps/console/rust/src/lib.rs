//! Read-only maintainer console. Sessions are checked on every request.
mod access;
mod pages;
mod reads;
mod server;
mod settings;
pub use access::{AddressGate, AddressRefusal};
pub use server::{protected_headers, router};

use axum::http::{HeaderMap, header};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio_postgres::{Client, GenericClient};

mod maintainers;
pub use maintainers::{Maintainerships, list_maintainers};

const COOKIE: &str = "__Host-console_session";
const TOUCH: &str = include_str!("touch-session.sql");

pub struct SessionHeaders {
    token_hash: [u8; 32],
    device_hash: [u8; 32],
}

impl SessionHeaders {
    /// Ambiguous cookie or device headers fail closed. Only the incumbent issuer's token shape is accepted.
    pub fn parse(headers: &HeaderMap) -> Option<Self> {
        let mut token = None;
        let mut total = 0usize;
        for header in headers.get_all(header::COOKIE) {
            let line = header.to_str().ok()?;
            total = total.checked_add(line.len())?;
            if total > 8192 {
                return None;
            }
            for part in line.split(';') {
                let part = part.trim();
                if part == COOKIE {
                    return None;
                }
                if let Some((name, value)) = part.split_once('=')
                    && name.trim() == COOKIE
                    && (name != COOKIE || token.replace(value).is_some())
                {
                    return None;
                }
            }
        }
        let token = token?;
        if token.len() != 43
            || !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || !token
                .as_bytes()
                .last()
                .is_some_and(|b| b"AEIMQUYcgkosw048".contains(b))
        {
            return None;
        }
        let all_devices = headers.get_all(header::USER_AGENT);
        let mut devices = all_devices.iter();
        let device = devices
            .next()
            .map_or(Some(""), |value| value.to_str().ok())?;
        if device.len() > 4096 || devices.next().is_some() {
            return None;
        }
        Some(Self {
            token_hash: Sha256::digest(token).into(),
            device_hash: Sha256::digest(device).into(),
        })
    }
}

pub struct SessionLimits {
    idle_ms: i64,
    absolute_ms: i64,
}

impl SessionLimits {
    pub fn new(idle_ms: i64, absolute_ms: i64) -> Option<Self> {
        ((60_000..=86_400_000).contains(&idle_ms) && (idle_ms..=86_400_000).contains(&absolute_ms))
            .then_some(Self {
                idle_ms,
                absolute_ms,
            })
    }
}

#[derive(Serialize)]
pub struct Maintainer {
    #[serde(skip)]
    id: String,
    name: String,
    login: String,
    role: Role,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Viewer,
    Operator,
    Admin,
}

#[derive(Debug)]
pub struct SessionUnavailable;

/// Atomically check and touch the Console session using the configured Console-only connection.
/// No passkey issuance, admin route, proxy trust, or authorization for a write is provided.
pub async fn touch(
    client: &Client,
    headers: &SessionHeaders,
    limits: &SessionLimits,
) -> Result<Option<Maintainer>, SessionUnavailable> {
    touch_on(client, headers, limits).await
}

async fn touch_on(
    client: &(impl GenericClient + Sync),
    headers: &SessionHeaders,
    limits: &SessionLimits,
) -> Result<Option<Maintainer>, SessionUnavailable> {
    let row = client
        .query_opt(
            TOUCH,
            &[
                &&headers.token_hash[..],
                &&headers.device_hash[..],
                &limits.idle_ms,
                &limits.absolute_ms,
            ],
        )
        .await
        .map_err(|_| SessionUnavailable)?;
    row.map(|row| {
        let field = |name| {
            row.try_get::<_, String>(name)
                .map_err(|_| SessionUnavailable)
        };
        let role = match field("role")?.as_str() {
            "viewer" => Role::Viewer,
            "operator" => Role::Operator,
            "admin" => Role::Admin,
            _ => return Err(SessionUnavailable),
        };
        Ok(Maintainer {
            id: field("maintainer_id")?,
            name: field("name")?,
            login: field("login")?,
            role,
        })
    })
    .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn only_unambiguous_console_issuer_tokens_are_admitted_for_lookup() {
        let token = "A".repeat(43);
        let h = |line: String| {
            let mut headers = HeaderMap::new();
            headers.insert(header::COOKIE, HeaderValue::from_str(&line).unwrap());
            headers
        };
        let valid = format!("theme=dark; {COOKIE}={token}");
        assert!(SessionHeaders::parse(&h(valid.clone())).is_some());
        for bad in [
            format!("session={token}"),
            format!("{COOKIE}={token}="),
            format!("{COOKIE}={}B", "A".repeat(42)),
            format!("{COOKIE}={token}; {COOKIE}={token}"),
            format!("{COOKIE} ={token}"),
        ] {
            assert!(SessionHeaders::parse(&h(bad)).is_none());
        }
        let mut twice = h(valid);
        twice.append(header::USER_AGENT, HeaderValue::from_static("one"));
        twice.append(header::USER_AGENT, HeaderValue::from_static("two"));
        assert!(SessionHeaders::parse(&twice).is_none());
    }

    #[test]
    fn limits_match_incumbent_bounds() {
        assert!(SessionLimits::new(60_000, 86_400_000).is_some());
        assert!(SessionLimits::new(86_400_000, 86_400_000).is_some());
        for (idle, absolute) in [(59_999, 60_000), (60_001, 60_000), (60_000, 86_400_001)] {
            assert!(SessionLimits::new(idle, absolute).is_none());
        }
    }
}
mod overview;
pub use overview::{Overview, read_overview};
