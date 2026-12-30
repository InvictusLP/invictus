//! Only this module opens outbound connections. Errors contain closed codes only.
use reqwest::{Url, dns, header::*};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;

pub fn is_blocked_address(text: &str) -> bool {
    text.parse().map_or(true, blocked)
}
fn blocked(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => matches!(
            a.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        // Admit global unicast only. This also excludes mapped, compatible and NAT64 addresses.
        IpAddr::V6(a) => {
            !matches!(a.segments()[0], 0x2000..=0x3fff)
                || matches!(
                    a.segments(),
                    [0x2001, 0 | 0xdb8, ..] | [0x2002, ..] | [0x3fff, 0..=0xfff, ..]
                )
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Scheme,
    Host,
    Port,
    Dns,
    BlockedAddress,
    Redirect,
    Timeout,
    TooLarge,
    ContentType,
    Network,
}
impl Error {
    pub fn code(self) -> &'static str {
        match self {
            Self::Scheme => "scheme",
            Self::Host => "host",
            Self::Port => "port",
            Self::Dns => "dns",
            Self::BlockedAddress => "blocked-address",
            Self::Redirect => "redirect",
            Self::Timeout => "timeout",
            Self::TooLarge => "too-large",
            Self::ContentType => "content-type",
            Self::Network => "network",
        }
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}
impl std::error::Error for Error {}

#[derive(Clone, Hash, PartialEq, Eq)]
pub struct Request {
    pub url: String,
    pub content_types: Vec<String>,
    pub max_bytes: usize,
    /// Bytes to keep of a 400 answer, capped at 4096 and `max_bytes`.
    pub refusal_bytes: usize,
    pub timeout: Duration,
    pub max_redirects: u8,
    pub headers: Vec<(String, String)>,
    /// Some sends a POST, None sends a GET.
    pub body: Option<String>,
}
impl Request {
    pub fn get(url: impl Into<String>, types: &[&str]) -> Self {
        Self {
            url: url.into(),
            content_types: types.iter().map(|t| t.to_string()).collect(),
            max_bytes: 5 << 20,
            refusal_bytes: 0,
            timeout: Duration::from_secs(10),
            max_redirects: 3,
            headers: vec![],
            body: None,
        }
    }
}
pub struct Response {
    pub status: u16,
    pub last_modified: Option<String>,
    pub retry_after_s: Option<u64>,
    pub body: Vec<u8>,
}
type Outcome = Result<Arc<Response>, Error>;

// Replace the resolver entirely. There is no fallback system lookup and no proxy.
struct Pinned(Vec<SocketAddr>);
impl dns::Resolve for Pinned {
    fn resolve(&self, _: dns::Name) -> dns::Resolving {
        let addresses: dns::Addrs = Box::new(self.0.clone().into_iter());
        Box::pin(async { Ok(addresses) })
    }
}

pub struct Client {
    limit: usize,
    pending: Mutex<HashMap<Request, watch::Receiver<Option<Outcome>>>>,
    #[cfg(test)]
    pub(crate) server: Option<SocketAddr>,
}
impl Client {
    pub fn new(limit: usize) -> Self {
        Self {
            limit,
            pending: Mutex::default(),
            #[cfg(test)]
            server: None,
        }
    }
    /// One in-flight send per complete request (including headers and limits).
    /// A cancelled leader closes the channel; followers never start a second paid call.
    pub async fn guarded_fetch(&self, request: Request) -> Outcome {
        let mut follower = None;
        let sender = {
            let mut pending = self.pending.lock().map_err(|_| Error::Network)?;
            if let Some(rx) = pending.get(&request) {
                follower = Some(rx.clone());
                None
            } else {
                if pending.len() >= self.limit {
                    return Err(Error::Network);
                }
                let (tx, rx) = watch::channel(None);
                pending.insert(request.clone(), rx);
                Some(tx)
            }
        };
        if let Some(mut rx) = follower {
            rx.changed().await.map_err(|_| Error::Network)?;
            return rx.borrow().clone().ok_or(Error::Network)?;
        }
        let _guard = Flight(self, &request);
        let deadline = request.timeout.min(Duration::from_secs(10));
        let result = tokio::time::timeout(deadline, self.send(&request))
            .await
            .unwrap_or(Err(Error::Timeout));
        if let Some(tx) = sender {
            tx.send_replace(Some(result.clone()));
        }
        result
    }

    async fn addresses(&self, host: &str, hop: u8) -> Result<Vec<SocketAddr>, Error> {
        #[cfg(test)]
        if let Some(server) = self.server {
            match host {
                "private.test" => {
                    return validate(vec!["10.0.0.1:443".parse().map_err(|_| Error::Dns)?]);
                }
                "mixed.test" => {
                    return validate(vec![
                        "8.8.8.8:443".parse().map_err(|_| Error::Dns)?,
                        "[::ffff:127.0.0.1]:443".parse().map_err(|_| Error::Dns)?,
                    ]);
                }
                "rebind.test" if hop > 0 => return validate(vec![server]),
                "hang.test" => return std::future::pending().await,
                _ => return Ok(vec![server]),
            }
        }
        let _ = hop;
        validate(
            tokio::net::lookup_host((host, 443))
                .await
                .map_err(|_| Error::Dns)?
                .collect(),
        )
    }

    async fn send(&self, req: &Request) -> Outcome {
        let mut url = Url::parse(&req.url).map_err(|_| Error::Scheme)?;
        let mut headers = HeaderMap::new();
        for (k, v) in &req.headers {
            let name = HeaderName::from_bytes(k.as_bytes()).map_err(|_| Error::Network)?;
            if matches!(name, HOST | CONTENT_LENGTH | TRANSFER_ENCODING | CONNECTION) {
                return Err(Error::Host);
            }
            let mut value = HeaderValue::from_str(v).map_err(|_| Error::Network)?;
            value.set_sensitive(true);
            headers.insert(name, value);
        }
        let mut body = req.body.as_ref();
        for hop in 0..=req.max_redirects.min(3) {
            if url.scheme() != "https" {
                return Err(Error::Scheme);
            }
            let host = url.domain().ok_or(Error::Host)?;
            if !url.username().is_empty() || url.password().is_some() {
                return Err(Error::Host);
            }
            if url.port_or_known_default() != Some(443) {
                return Err(Error::Port);
            }
            let addresses = self.addresses(host, hop).await?;
            let client = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .dns_resolver(Arc::new(Pinned(addresses)))
                .build()
                .map_err(|_| Error::Network)?;
            let target = url.clone();
            #[cfg(test)]
            let target = if let Some(server) = self.server {
                let mut test = target;
                test.set_scheme("http").map_err(|_| Error::Scheme)?;
                test.set_port(Some(server.port()))
                    .map_err(|_| Error::Port)?;
                test
            } else {
                target
            };
            headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
            let builder = match body {
                Some(data) => client.post(target).body(data.clone()),
                None => client.get(target),
            };
            let mut res = builder
                .headers(headers.clone())
                .send()
                .await
                .map_err(|_| Error::Network)?;
            let status = res.status().as_u16();
            let header = |name: HeaderName| {
                let mut values = res.headers().get_all(name).iter();
                let text = values.next()?.to_str().ok()?;
                values.next().is_none().then_some(text)
            };
            if matches!(status, 301 | 302 | 303 | 307 | 308) {
                let next = url
                    .join(header(LOCATION).ok_or(Error::Redirect)?)
                    .map_err(|_| Error::Redirect)?;
                if next.origin() != url.origin() {
                    headers.clear();
                    body = None;
                }
                if status == 303 {
                    body = None;
                }
                url = next;
                continue;
            }
            let retry_after_s = header(RETRY_AFTER)
                .map(str::trim)
                .filter(|s| s.bytes().all(|b| b.is_ascii_digit()))
                .and_then(|s| s.parse().ok());
            let mut out = Response {
                status,
                retry_after_s,
                last_modified: None,
                body: vec![],
            };
            if res.status().is_success() {
                let mime = header(CONTENT_TYPE)
                    .and_then(|s| s.split(';').next())
                    .ok_or(Error::ContentType)?
                    .trim();
                if !req
                    .content_types
                    .iter()
                    .any(|t| mime.eq_ignore_ascii_case(t))
                    || res
                        .headers()
                        .get_all(CONTENT_ENCODING)
                        .iter()
                        .any(|v| v != "identity")
                {
                    return Err(Error::ContentType);
                }
                out.last_modified = header(LAST_MODIFIED).map(String::from);
                if res
                    .content_length()
                    .is_some_and(|n| n > req.max_bytes as u64)
                {
                    return Err(Error::TooLarge);
                }
                while let Some(chunk) = res.chunk().await.map_err(|_| Error::Network)? {
                    if chunk.len() > req.max_bytes - out.body.len() {
                        return Err(Error::TooLarge);
                    }
                    out.body.extend_from_slice(&chunk);
                }
            } else if status == 400 {
                let limit = req.refusal_bytes.min(4096).min(req.max_bytes);
                while out.body.len() < limit
                    && let Some(chunk) = res.chunk().await.map_err(|_| Error::Network)?
                {
                    let room = limit - out.body.len();
                    out.body.extend_from_slice(&chunk[..chunk.len().min(room)]);
                }
            }
            return Ok(Arc::new(out));
        }
        Err(Error::Redirect)
    }
}
fn validate(addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, Error> {
    if addrs.is_empty() {
        return Err(Error::Dns);
    }
    if addrs.iter().any(|addr| blocked(addr.ip())) {
        return Err(Error::BlockedAddress);
    }
    Ok(addrs)
}
struct Flight<'a>(&'a Client, &'a Request);
impl Drop for Flight<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = self.0.pending.lock() {
            pending.remove(self.1);
        }
    }
}
