//! What every answer shares: RFC 9457 problems, the trace id, the browser headers and the cached read.
use std::{
    borrow::Cow,
    collections::{HashMap, VecDeque},
    future::Future,
    hash::{BuildHasher, Hasher, RandomState},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
};

use axum::{
    body::{Body, Bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::OnceCell;

use super::{REQUEST_LIMIT, ReadError, settings::Settings, unix_seconds};

pub(super) const JSON: HeaderValue = HeaderValue::from_static("application/json; charset=utf-8");
const PROBLEM: HeaderValue = HeaderValue::from_static("application/problem+json; charset=utf-8");
const NO_STORE: HeaderValue = HeaderValue::from_static("no-store");

/// The most broken rules one refusal names.
pub(super) const MAX_ERRORS: usize = 50;

/// The field of a problem that its `Retry-After` header repeats.
const RETRY_AFTER: &str = "retryAfterSeconds";

/// One refused field of a request, as the contract's problem names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Issue {
    pub(super) field: String,
    pub(super) code: &'static str,
    /// Empty when the code says it all.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(super) message: String,
}

/// A refusal. A handler returns it without a body; `shell` writes the body, since only it knows the trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Problem {
    status: StatusCode,
    code: &'static str,
    title: Cow<'static, str>,
    /// What this refusal says beside the fields every one has.
    extra: Vec<(&'static str, Value)>,
    errors: Vec<Issue>,
    cookie: Option<&'static str>,
}

impl Problem {
    pub(super) const fn new(status: StatusCode, code: &'static str, title: &'static str) -> Self {
        Self {
            status,
            code,
            title: Cow::Borrowed(title),
            extra: Vec::new(),
            errors: Vec::new(),
            cookie: None,
        }
    }

    pub(super) const fn not_found(title: &'static str) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", title)
    }

    /// Nothing to answer with yet, and why.
    pub(super) fn unavailable(title: impl Into<Cow<'static, str>>) -> Self {
        Self {
            title: title.into(),
            ..Self::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", "")
        }
    }

    /// A request that keeps every rule of the contract and still cannot be answered.
    pub(super) fn unanswerable(title: impl Into<Cow<'static, str>>) -> Self {
        Self {
            title: title.into(),
            ..Self::invalid(Vec::new())
        }
    }

    /// A request that keeps every rule of the contract, which the settings or the rows do not take.
    pub(super) fn refused(code: &'static str, title: impl Into<Cow<'static, str>>) -> Self {
        Self {
            title: title.into(),
            ..Self::new(StatusCode::BAD_REQUEST, code, "")
        }
    }

    /// The refusal, that also sets a cookie.
    pub(super) fn with_cookie(mut self, cookie: &'static str) -> Self {
        self.cookie = Some(cookie);
        self
    }

    /// One refusal of what two parts of a request break.
    pub(super) fn and(mut self, other: Self) -> Self {
        self.errors.extend(other.errors);
        self.errors.truncate(MAX_ERRORS);
        self
    }

    pub(super) fn invalid(errors: Vec<Issue>) -> Self {
        Self {
            errors,
            ..Self::new(StatusCode::BAD_REQUEST, "invalid_input", "Invalid input")
        }
    }

    pub(super) fn not_implemented(operation: &str) -> Self {
        Self {
            extra: vec![("detail", format!("{operation} is not served yet.").into())],
            ..Self::new(
                StatusCode::NOT_IMPLEMENTED,
                "not_implemented",
                "Not implemented",
            )
        }
    }

    pub(super) const fn forbidden(code: &'static str, title: &'static str) -> Self {
        Self::new(StatusCode::FORBIDDEN, code, title)
    }

    /// A write that what is stored now does not allow.
    pub(super) fn conflict(code: &'static str, title: impl Into<Cow<'static, str>>) -> Self {
        Self {
            title: title.into(),
            ..Self::new(StatusCode::CONFLICT, code, "")
        }
    }

    pub(super) fn with(mut self, name: &'static str, value: impl Into<Value>) -> Self {
        self.extra.push((name, value.into()));
        self
    }

    pub(super) fn with_issues(mut self, errors: Vec<Issue>) -> Self {
        self.errors = errors;
        self
    }

    pub(super) fn retry_after(self, seconds: u32) -> Self {
        self.with(RETRY_AFTER, seconds)
    }

    #[cfg(test)]
    pub(super) fn issues(&self) -> &[Issue] {
        &self.errors
    }

    pub(super) fn render(self, trace: &str) -> Response {
        let mut body = json!({
            "type": "about:blank",
            "status": self.status.as_u16(),
            "code": self.code,
            "title": self.title,
            "instance": format!("urn:trace:{trace}"),
        });
        let retry_after = self
            .extra
            .iter()
            .find(|(name, _)| *name == RETRY_AFTER)
            .and_then(|(_, seconds)| HeaderValue::from_str(&seconds.to_string()).ok());
        for (name, value) in self.extra {
            body[name] = value;
        }
        if !self.errors.is_empty() {
            body["errors"] = json!(self.errors);
        }
        let mut response = (
            self.status,
            [
                (header::CONTENT_TYPE, PROBLEM),
                (header::CACHE_CONTROL, NO_STORE),
            ],
            body.to_string(),
        )
            .into_response();
        if let Some(seconds) = retry_after {
            response.headers_mut().insert(header::RETRY_AFTER, seconds);
        }
        if let Some(cookie) = self.cookie {
            response
                .headers_mut()
                .insert(header::SET_COOKIE, HeaderValue::from_static(cookie));
        }
        response
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let mut response = self.status.into_response();
        response.extensions_mut().insert(self);
        response
    }
}

impl From<ReadError> for Problem {
    fn from(error: ReadError) -> Self {
        match error {
            ReadError::Refused(problem) => *problem,
            ReadError::Unavailable => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "unavailable",
                "Data unavailable",
            ),
            ReadError::InvalidOutput => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "invalid_output",
                "Internal error",
            ),
            ReadError::UnknownChain | ReadError::RefusedValue | ReadError::Unstated => Self::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "Internal error",
            ),
        }
    }
}

/// The caller's trace id from a well-formed `traceparent`, else a new one. No other id of the caller is trusted.
pub(super) fn trace_id(headers: &HeaderMap) -> String {
    let caller = headers
        .get("traceparent")
        .and_then(|value| value.to_str().ok())
        .and_then(|text| {
            let parts: Vec<&str> = text.trim().split('-').collect();
            let hex = |part: &str, length: usize| {
                part.len() == length
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            };
            let named = |part: &str| part.bytes().any(|b| b != b'0');
            let [version, trace, span, flags, rest @ ..] = parts.as_slice() else {
                return None;
            };
            (hex(version, 2)
                && *version != "ff"
                && (rest.is_empty() || *version != "00")
                && hex(trace, 32)
                && named(trace)
                && hex(span, 16)
                && named(span)
                && hex(flags, 2))
            .then(|| (*trace).to_owned())
        });
    // An id to find a log line by, not a secret: the standard library's randomly keyed hasher is enough.
    caller.unwrap_or_else(|| {
        let half = || RandomState::new().build_hasher().finish();
        format!("{:016x}{:016x}", half(), half() | 1)
    })
}

/// The security headers of every answer. The CSP is off: an API answer is JSON.
pub(super) const SECURITY: [(&str, &str); 12] = [
    ("cross-origin-opener-policy", "same-origin"),
    ("cross-origin-resource-policy", "same-site"),
    ("origin-agent-cluster", "?1"),
    ("referrer-policy", "no-referrer"),
    (
        "strict-transport-security",
        "max-age=31536000; includeSubDomains",
    ),
    ("x-content-type-options", "nosniff"),
    ("x-dns-prefetch-control", "off"),
    ("x-download-options", "noopen"),
    ("x-frame-options", "SAMEORIGIN"),
    ("x-permitted-cross-domain-policies", "none"),
    ("x-xss-protection", "0"),
    ("vary", "Origin"),
];

/// The only origin a browser may read from, and how long it may keep a preflight's answer.
#[derive(Clone)]
pub(super) struct Browser {
    pub(super) origin: HeaderValue,
    pub(super) max_age: HeaderValue,
}

/// Whether a write comes from the web's own page and is JSON, so that no other site's form or script can send one with
/// the visitor's cookie.
fn own_site(request: &Request, web: &HeaderValue) -> Result<(), Problem> {
    if [Method::GET, Method::HEAD, Method::OPTIONS].contains(request.method()) {
        return Ok(());
    }
    let headers = request.headers();
    let site = headers.get("sec-fetch-site").map(HeaderValue::as_bytes);
    if headers.get(header::ORIGIN) != Some(web)
        || !matches!(site, None | Some(b"same-origin" | b"same-site"))
    {
        return Err(Problem::new(
            StatusCode::FORBIDDEN,
            "cross_site",
            "Cross-site request refused",
        ));
    }
    let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
    let has_body = headers.contains_key(header::TRANSFER_ENCODING)
        || text(header::CONTENT_LENGTH).is_some_and(|length| length != "0");
    let is_json = text(header::CONTENT_TYPE)
        .and_then(|kind| kind.split(';').next())
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"));
    if has_body && !is_json {
        return Err(Problem::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "Unsupported media type",
        ));
    }
    Ok(())
}

/// Wraps every answer: a problem's body with its trace, the security headers, and CORS for the web origin alone.
pub(super) async fn shell(State(web): State<Browser>, request: Request, next: Next) -> Response {
    let trace = trace_id(request.headers());
    let from_web =
        (request.headers().get(header::ORIGIN) == Some(&web.origin)).then(|| web.origin.clone());
    let preflight = from_web.is_some()
        && request.method() == Method::OPTIONS
        && request
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut response = if preflight {
        let mut response = StatusCode::NO_CONTENT.into_response();
        response
            .headers_mut()
            .insert(header::ACCESS_CONTROL_MAX_AGE, web.max_age);
        for (name, value) in [
            ("access-control-allow-methods", "GET, POST, PATCH, DELETE"),
            (
                "access-control-allow-headers",
                "content-type, idempotency-key",
            ),
        ] {
            response.headers_mut().insert(
                HeaderName::from_static(name),
                HeaderValue::from_static(value),
            );
        }
        response
    } else if let Err(problem) = own_site(&request, &web.origin) {
        problem.into_response()
    } else {
        next.run(request).await
    };
    if let Some(problem) = response.extensions_mut().remove::<Problem>() {
        response = problem.render(&trace);
    }
    let headers = response.headers_mut();
    for (name, value) in SECURITY {
        headers.append(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
    if let Some(origin) = from_web {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
            HeaderValue::from_static("true"),
        );
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("retry-after, etag, traceparent"),
        );
    }
    response
}

/// How long a public answer may be reused. Its version is the epoch of `max_age`: the stored rows have no revision.
#[derive(Clone, Copy)]
pub(super) struct Policy {
    pub(super) operation: &'static str,
    pub(super) max_age: u64,
    pub(super) stale: u64,
}

fn etag(operation: &str, input: &Value, version: &str) -> String {
    // `serde_json` keeps an object's keys sorted, so equal inputs have equal text.
    let digest = Sha256::digest(format!("{operation}\0{input}\0{version}"));
    format!("\"{}\"", &URL_SAFE_NO_PAD.encode(digest)[..22])
}

fn holds(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .any(|text| {
            text.trim() == "*"
                || text
                    .split(',')
                    .any(|tag| tag.trim().trim_start_matches("W/") == etag)
        })
}

/// The serialized answers of one process, oldest dropped first once they pass `api.cache.maxBytes`. A key holds its version, so
/// an entry is never stale; it is only no longer asked for.
pub(super) struct Cache {
    kept: Mutex<Kept>,
    building: AtomicUsize,
    settings: Arc<Settings>,
}

/// One of the answers being built, until it is dropped: built, failed or left by its caller.
struct Building<'a>(&'a AtomicUsize);

impl<'a> Building<'a> {
    /// None once `most` are being built.
    fn start(count: &'a AtomicUsize, most: usize) -> Option<Self> {
        let more = |building| (building < most).then_some(building + 1);
        count.fetch_update(Relaxed, Relaxed, more).ok()?;
        Some(Self(count))
    }
}

impl Drop for Building<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Relaxed);
    }
}

#[derive(Default)]
struct Kept {
    entries: HashMap<String, Arc<OnceCell<Bytes>>>,
    order: VecDeque<(String, usize)>,
    bytes: usize,
}

/// Entries that failed or whose caller left: swept once this many more than the kept ones exist.
const MAX_UNBUILT: usize = 1_024;

impl Cache {
    pub(super) fn new(settings: Arc<Settings>) -> Self {
        Self {
            kept: Mutex::default(),
            building: AtomicUsize::new(0),
            settings,
        }
    }

    fn kept(&self) -> std::sync::MutexGuard<'_, Kept> {
        // The map stays consistent between statements, so a panic elsewhere does not spoil it.
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The answer for `key`: the kept bytes, else built once however many callers ask at the same time.
    async fn body(
        &self,
        key: &str,
        build: impl Future<Output = Result<Bytes, ReadError>>,
    ) -> Result<Bytes, ReadError> {
        let cell = {
            let mut kept = self.kept();
            if kept.entries.len() > kept.order.len() + MAX_UNBUILT {
                kept.entries
                    .retain(|_, cell| cell.initialized() || Arc::strong_count(cell) > 1);
            }
            Arc::clone(kept.entries.entry(key.to_owned()).or_default())
        };
        let mut built = false;
        let bytes = cell
            .get_or_try_init(|| async {
                let most = self.settings.now().cache.max_in_flight;
                let _building = Building::start(&self.building, most).ok_or_else(|| {
                    let title = "Too many concurrent requests";
                    Problem::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", title)
                        .retry_after(1)
                })?;
                let bytes = build.await?;
                built = true;
                Ok::<_, ReadError>(bytes)
            })
            .await?
            .clone();
        if built {
            let mut kept = self.kept();
            kept.entries.insert(key.to_owned(), cell);
            kept.order.push_back((key.to_owned(), bytes.len()));
            kept.bytes += bytes.len();
            let max_bytes = self.settings.now().cache.max_bytes;
            while kept.bytes > max_bytes {
                let Some((oldest, size)) = kept.order.pop_front() else {
                    break;
                };
                kept.entries.remove(&oldest);
                kept.bytes -= size;
            }
        }
        Ok(bytes)
    }
}

/// Answers a public read from the cache: a matching `If-None-Match` is a 304 with nothing built.
pub(super) async fn cached<T: Serialize>(
    cache: &Cache,
    headers: &HeaderMap,
    policy: Policy,
    input: &Value,
    read: impl Future<Output = Result<T, ReadError>>,
) -> Response {
    let version = match unix_seconds() {
        Ok(now) => now.unsigned_abs() / policy.max_age,
        Err(error) => return Problem::from(error).into_response(),
    };
    cached_as(cache, headers, policy, input, &version.to_string(), read).await
}

/// `cached`, for an answer whose version is more than the epoch.
pub(super) async fn cached_as<T: Serialize>(
    cache: &Cache,
    headers: &HeaderMap,
    policy: Policy,
    input: &Value,
    version: &str,
    read: impl Future<Output = Result<T, ReadError>>,
) -> Response {
    cached_snapshot(cache, headers, policy, input, version, None, read).await
}

pub(super) async fn cached_snapshot<T: Serialize>(
    cache: &Cache,
    headers: &HeaderMap,
    policy: Policy,
    input: &Value,
    version: &str,
    snapshot: Option<(&str, bool)>,
    read: impl Future<Output = Result<T, ReadError>>,
) -> Response {
    let tag = etag(policy.operation, input, version);
    let key =
        snapshot.map(|(stamp, _)| etag(policy.operation, input, &format!("{version}.{stamp}")));
    let cache_key = key.as_deref().unwrap_or(&tag);
    let etag = match snapshot {
        Some((_, false)) => tag.as_str(),
        _ => cache_key,
    };
    let mut response = if snapshot.is_none() && holds(headers, etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let build = async {
            let answer = read.await?;
            serde_json::to_vec(&answer)
                .map(Bytes::from)
                .map_err(|_| ReadError::InvalidOutput)
        };
        match tokio::time::timeout(REQUEST_LIMIT, cache.body(cache_key, build)).await {
            Ok(Ok(_)) if cache_key == etag && holds(headers, etag) => {
                StatusCode::NOT_MODIFIED.into_response()
            }
            Ok(Ok(bytes)) => ([(header::CONTENT_TYPE, JSON)], Body::from(bytes)).into_response(),
            Ok(Err(error)) => return Problem::from(error).into_response(),
            Err(_) => return Problem::from(ReadError::Unavailable).into_response(),
        }
    };
    let control = if matches!(snapshot, Some((_, true))) {
        "public, max-age=0, must-revalidate".to_owned()
    } else {
        format!(
            "public, max-age={}, stale-while-revalidate={}",
            policy.max_age, policy.stale
        )
    };
    for (name, value) in [(header::ETAG, etag), (header::CACHE_CONTROL, &control)] {
        match HeaderValue::from_str(value) {
            Ok(value) => response.headers_mut().insert(name, value),
            Err(_) => return Problem::from(ReadError::InvalidOutput).into_response(),
        };
    }
    response
        .headers_mut()
        .insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    response
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::Ordering;

    use super::*;

    fn with(name: &'static str, value: &'static str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(name, HeaderValue::from_static(value));
        headers
    }

    #[test]
    fn a_trace_is_the_callers_only_when_its_header_is_well_formed() {
        let trace = "4bf92f3577b34da6a3ce929d0e0e4736";
        assert_eq!(
            trace_id(&with(
                "traceparent",
                "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
            )),
            trace
        );
        for bad in [
            "",
            "4bf92f3577b34da6a3ce929d0e0e4736",
            "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra",
            "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
            "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
        ] {
            let made = trace_id(&with("traceparent", bad));
            assert_ne!(made, trace, "{bad}");
            assert_eq!(made.len(), 32);
            assert_ne!(made, trace_id(&HeaderMap::new()));
        }
    }

    #[test]
    fn a_kept_entity_is_matched_in_a_list_weak_or_by_a_star() {
        for held in ["\"a\"", "\"b\", W/\"a\"", " * "] {
            assert!(holds(&with("if-none-match", held), "\"a\""), "{held}");
        }
        assert!(!holds(&with("if-none-match", "\"b\""), "\"a\""));
        assert!(!holds(&HeaderMap::new(), "\"a\""));
    }

    #[tokio::test]
    async fn one_build_answers_every_caller_and_a_failure_is_not_kept() {
        let cache = Cache::new(Arc::default());
        let builds = AtomicUsize::new(0);
        let build = |fails: bool| {
            let builds = &builds;
            async move {
                builds.fetch_add(1, Ordering::SeqCst);
                tokio::task::yield_now().await;
                if fails {
                    Err(ReadError::Unavailable)
                } else {
                    Ok(Bytes::from_static(b"{}"))
                }
            }
        };
        assert_eq!(
            cache.body("k", build(true)).await,
            Err(ReadError::Unavailable)
        );
        let (a, b) = tokio::join!(cache.body("k", build(false)), cache.body("k", build(false)));
        assert_eq!(a, b);
        assert!(a.is_ok());
        assert_eq!(builds.load(Ordering::SeqCst), 2);
        assert_eq!(cache.kept().bytes, 2);
    }

    #[tokio::test]
    async fn an_answer_past_the_bound_is_refused_and_one_that_ends_makes_room() {
        let cache = Cache::new(Arc::default());
        let most = cache.settings.now().cache.max_in_flight;
        let all: Vec<_> = (0..most)
            .map(|_| Building::start(&cache.building, most).unwrap())
            .collect();
        let build = || async { Ok(Bytes::from_static(b"{}")) };
        let Err(ReadError::Refused(refused)) = cache.body("k", build()).await else {
            panic!("one more was built");
        };
        let refused = refused.render("trace");
        assert_eq!(refused.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(refused.headers()[header::RETRY_AFTER], "1");
        drop(all);
        assert!(cache.body("k", build()).await.is_ok());
        assert_eq!(cache.building.load(Relaxed), 0);
    }

    #[tokio::test]
    async fn the_oldest_answers_leave_first_once_the_bound_is_passed() {
        let cache = Cache::new(Arc::default());
        for key in ["a", "b", "c"] {
            cache
                .body(key, async { Ok(Bytes::from(vec![0; 32_000_000])) })
                .await
                .unwrap();
        }
        let kept = cache.kept();
        assert_eq!(kept.bytes, 64_000_000);
        assert!(!kept.entries.contains_key("a"));
        assert!(kept.entries.contains_key("c"));
    }
}
