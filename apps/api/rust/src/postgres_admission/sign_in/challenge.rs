//! Siteverify policy. The fixed-origin HTTPS peer and shared replay fence are
//! still sealed ports: this module has no production implementations or
//! configuration constructor, and never treats body bytes as transport proof.
use serde::{Deserialize, de::IgnoredAny};
use sha2::{Digest, Sha256};
use std::{
    future::Future,
    net::IpAddr,
    time::{Duration, Instant, SystemTime},
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use zeroize::Zeroizing;

pub const SITEVERIFY_URL: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
pub const MAX_RESPONSE_BYTES: usize = 16_384;
pub const REQUEST_BUDGET: Duration = Duration::from_secs(5);
const TOKEN_LIFETIME: Duration = Duration::from_secs(300);
const RESERVATION_LIFETIME: Duration = Duration::from_secs(305);
const MAX_TOKEN: usize = 2_048;

/// Non-Clone, non-Copy result of an authenticated and atomically claimed call.
///
/// ```compile_fail
/// use invictus_api::postgres_admission::sign_in::AcceptedChallenge;
/// let _ = AcceptedChallenge { deadline: std::time::Instant::now() };
/// ```
///
/// ```compile_fail
/// use invictus_api::postgres_admission::sign_in::AcceptedChallenge;
/// fn replay(challenge: AcceptedChallenge) {
///     drop(challenge);
///     drop(challenge);
/// }
/// ```
pub struct AcceptedChallenge {
    deadline: Instant,
}

impl AcceptedChallenge {
    pub(super) fn consume_deadline(self) -> Instant {
        self.deadline
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SiteverifyRefusal {
    ChallengeFailed,
    ExpiredOrDuplicate,
    Unavailable,
}

/// Supplied by an audited ingress peer/forwarded-IP adapter, not a header string.
pub struct ConfirmedPeer(IpAddr);

struct Widget {
    hostname: String,
    action: String,
    secret: Zeroizing<String>,
    replay_cohort: [u8; 32],
}

/// The form is produced only from the configured private widget and submitted
/// token. It is neither Clone nor Debug; do not log it or copy it to telemetry.
pub struct SiteverifyRequest(Zeroizing<String>);

impl SiteverifyRequest {
    pub const URL: &'static str = SITEVERIFY_URL;
    pub const METHOD: &'static str = "POST";
    pub const CONTENT_TYPE: &'static str = "application/x-www-form-urlencoded";

    pub fn body(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

/// Only the audited egress implementation may build this. Unlike response JSON,
/// TLS peer, DNS, location, redirects, duplicate wire headers and read limits
/// are measured by that actual connection, never asserted by request input.
pub struct ConfirmedSiteverifyResponse {
    url: String,
    redirects: u8,
    status: u16,
    content_types: Vec<String>,
    body: Vec<u8>,
}

pub struct ReplayDigest([u8; 32]);

impl ReplayDigest {
    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reservation {
    Acquired,
    Duplicate,
}

// Implement in reviewed, sibling ports only. There are no production
// implementers in this patch, so neither arbitrary JSON nor custom caller
// transports can mint a challenge capability.
mod sealed {
    pub trait Egress {}
    pub trait Replay {}
}

pub trait AuditedSiteverifyHttps: sealed::Egress + Send + Sync {
    /// Enforce the fixed request URL on 443, checked public DNS and the exact
    /// dialed address, validated TLS hostname, no proxy/redirect/retry, exactly
    /// one media header, identity encoding and a streamed MAX_RESPONSE_BYTES
    /// limit before allocation. Return no confirmed response on uncertainty.
    fn send(
        &self,
        request: SiteverifyRequest,
        deadline: Instant,
    ) -> impl Future<Output = Result<ConfirmedSiteverifyResponse, SiteverifyRefusal>> + Send;
}

pub trait SharedSiteverifyReplayFence: sealed::Replay + Send + Sync {
    /// One atomic, non-evictable reservation across every replica and worker
    /// accepting this deployment's widget tokens. Retain through the entire
    /// token horizon, even on canceled/failed processing. No read-then-set or
    /// assumed success on ambiguous acknowledgements.
    fn reserve_once(
        &self,
        digest: ReplayDigest,
        retain_for: Duration,
        deadline: Instant,
    ) -> impl Future<Output = Result<Reservation, SiteverifyRefusal>> + Send;
}

pub struct SiteverifyAdapter<E, R> {
    egress: E,
    replay: R,
    widget: Widget,
}

impl<E: AuditedSiteverifyHttps, R: SharedSiteverifyReplayFence> SiteverifyAdapter<E, R> {
    pub async fn verify(
        &self,
        token: &str,
        peer: &ConfirmedPeer,
    ) -> Result<AcceptedChallenge, SiteverifyRefusal> {
        if !valid_hostname(&self.widget.hostname)
            || !valid_action(&self.widget.action)
            || self.widget.replay_cohort == [0; 32]
        {
            return Err(SiteverifyRefusal::Unavailable);
        }
        let form = form(&self.widget.secret, token, peer.0)?;
        let deadline = Instant::now()
            .checked_add(REQUEST_BUDGET)
            .ok_or(SiteverifyRefusal::Unavailable)?;
        let expires = tokio::time::timeout_at(deadline.into(), async {
            // Reserve before egress. Cloudflare documents a convergence window
            // in which multiple simultaneous Siteverify calls may succeed.
            match self
                .replay
                .reserve_once(
                    replay_digest(&self.widget.replay_cohort, token),
                    RESERVATION_LIFETIME,
                    deadline,
                )
                .await?
            {
                Reservation::Acquired => (),
                Reservation::Duplicate => return Err(SiteverifyRefusal::ExpiredOrDuplicate),
            }
            if Instant::now() >= deadline {
                return Err(SiteverifyRefusal::Unavailable);
            }
            let response = self.egress.send(form, deadline).await?;
            let received = Instant::now();
            if received >= deadline {
                return Err(SiteverifyRefusal::Unavailable);
            }
            let remaining = decode(
                &response,
                &self.widget.hostname,
                &self.widget.action,
                SystemTime::now(),
            )?;
            received
                .checked_add(remaining)
                .ok_or(SiteverifyRefusal::Unavailable)
        })
        .await
        .map_err(|_| SiteverifyRefusal::Unavailable)??;
        let finish = Instant::now();
        if finish >= deadline {
            return Err(SiteverifyRefusal::Unavailable);
        }
        if expires <= finish {
            return Err(SiteverifyRefusal::ExpiredOrDuplicate);
        }
        Ok(AcceptedChallenge { deadline: expires })
    }
}

fn valid_hostname(value: &str) -> bool {
    value.contains('.')
        && value.len() <= 253
        && value.parse::<IpAddr>().is_err()
        && value.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
}

fn valid_action(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn form(
    secret: &str,
    token: &str,
    remote_ip: IpAddr,
) -> Result<SiteverifyRequest, SiteverifyRefusal> {
    if token.is_empty() || token.len() > MAX_TOKEN || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(SiteverifyRefusal::ChallengeFailed);
    }
    if secret.is_empty()
        || secret.len() > MAX_TOKEN
        || !secret.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(SiteverifyRefusal::Unavailable);
    }
    let encoded = form_urlencoded::Serializer::new(String::with_capacity(
        3 * (secret.len() + token.len()) + 96,
    ))
    .append_pair("secret", secret)
    .append_pair("response", token)
    .append_pair("remoteip", &remote_ip.to_string())
    .finish();
    Ok(SiteverifyRequest(Zeroizing::new(encoded)))
}

fn replay_digest(cohort: &[u8; 32], token: &str) -> ReplayDigest {
    let mut hash = Sha256::new();
    hash.update(b"invictus:turnstile:reservation:v1\0");
    // Stable server provisioning across all replicas and key rotations, never a random nonce per request.
    hash.update(cohort);
    hash.update(token.as_bytes());
    ReplayDigest(hash.finalize().into())
}

fn valid_media(fields: &[String]) -> bool {
    let [value] = fields else {
        return false;
    };
    let mut fields = value.split(';');
    if fields
        .next()
        .is_none_or(|media| !media.trim().eq_ignore_ascii_case("application/json"))
    {
        return false;
    }
    if let Some(param) = fields.next() {
        let Some((key, val)) = param.trim().split_once('=') else {
            return false;
        };
        if !key.trim().eq_ignore_ascii_case("charset")
            || !(val.trim().eq_ignore_ascii_case("utf-8")
                || val.trim().eq_ignore_ascii_case("\"utf-8\""))
        {
            return false;
        }
    }
    fields.next().is_none()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    success: bool,
    challenge_ts: Option<String>,
    hostname: Option<String>,
    action: Option<String>,
    #[serde(default, rename = "error-codes")]
    errors: Vec<String>,
    #[serde(rename = "cdata")]
    _cdata: Option<IgnoredAny>,
    #[serde(rename = "metadata")]
    _metadata: Option<IgnoredAny>,
}

fn decode(
    response: &ConfirmedSiteverifyResponse,
    host: &str,
    action: &str,
    now: SystemTime,
) -> Result<Duration, SiteverifyRefusal> {
    if response.status != 200
        || response.redirects != 0
        || response.url != SITEVERIFY_URL
        || !valid_media(&response.content_types)
        || response.body.len() > MAX_RESPONSE_BYTES
    {
        return Err(SiteverifyRefusal::Unavailable);
    }
    let answer: Answer =
        serde_json::from_slice(&response.body).map_err(|_| SiteverifyRefusal::Unavailable)?;
    if answer.errors.len() > 8
        || answer
            .errors
            .iter()
            .enumerate()
            .any(|(i, error)| error.len() > 64 || answer.errors[..i].contains(error))
    {
        return Err(SiteverifyRefusal::Unavailable);
    }
    if !answer.success {
        if answer.errors.iter().any(|e| {
            !matches!(
                e.as_str(),
                "missing-input-response" | "invalid-input-response" | "timeout-or-duplicate"
            )
        }) {
            return Err(SiteverifyRefusal::Unavailable);
        }
        return Err(
            if answer.errors.iter().any(|e| e == "timeout-or-duplicate") {
                SiteverifyRefusal::ExpiredOrDuplicate
            } else {
                SiteverifyRefusal::ChallengeFailed
            },
        );
    }
    if !answer.errors.is_empty() {
        return Err(SiteverifyRefusal::Unavailable);
    }
    if answer.hostname.as_deref() != Some(host) || answer.action.as_deref() != Some(action) {
        return Err(SiteverifyRefusal::ChallengeFailed);
    }
    let timestamp = answer
        .challenge_ts
        .filter(|v| v.len() <= 40 && v.is_ascii())
        .ok_or(SiteverifyRefusal::Unavailable)?;
    let solved =
        OffsetDateTime::parse(&timestamp, &Rfc3339).map_err(|_| SiteverifyRefusal::Unavailable)?;
    let nanos = now
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|_| SiteverifyRefusal::Unavailable)?
        .as_nanos();
    let checked_wall = OffsetDateTime::from_unix_timestamp_nanos(
        i128::try_from(nanos).map_err(|_| SiteverifyRefusal::Unavailable)?,
    )
    .map_err(|_| SiteverifyRefusal::Unavailable)?;
    let age: Duration = (checked_wall - solved)
        .try_into()
        .map_err(|_| SiteverifyRefusal::ChallengeFailed)?;
    TOKEN_LIFETIME
        .checked_sub(age)
        .filter(|duration| !duration.is_zero())
        .ok_or(SiteverifyRefusal::ExpiredOrDuplicate)
}

#[cfg(test)]
mod fixture;
