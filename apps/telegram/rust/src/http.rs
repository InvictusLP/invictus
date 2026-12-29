//! Single origin per client. No redirects, proxy, automatic retries or transport errors in logs.
use axum::{
    body::{Body, to_bytes},
    http::{HeaderValue, Request, StatusCode, header},
};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    time::timeout,
};
use tokio_rustls::{
    TlsConnector,
    rustls::{ClientConfig, RootCertStore, crypto::aws_lc_rs, pki_types::ServerName},
};
use url::Url;

pub struct Client {
    origin: Url,
    bearer: Option<HeaderValue>,
    tls: Option<TlsConnector>,
    timeout: Duration,
}

pub type Answer = Option<(StatusCode, Vec<u8>)>;

impl Client {
    pub fn new(
        origin: Url,
        bearer: Option<HeaderValue>,
        timeout: Duration,
    ) -> Result<Self, &'static str> {
        let tls = if origin.scheme() == "https" {
            let mut roots = RootCertStore::empty();
            roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
            if roots.is_empty() {
                return Err("Missing trusted roots");
            }
            // Named, not left to the default: in the workspace other crates enable a second backend and the default panics.
            let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
                .with_safe_default_protocol_versions()
                .map_err(|_| "TLS unavailable")?
                .with_root_certificates(roots)
                .with_no_client_auth();
            Some(TlsConnector::from(Arc::new(tls)))
        } else {
            None
        };
        Ok(Self {
            origin,
            bearer,
            tls,
            timeout,
        })
    }

    pub async fn call(
        &self,
        path: &str,
        body: Option<Value>,
        key: Option<&str>,
        budget: usize,
    ) -> Answer {
        self.request(path, body, key, budget, None).await
    }
    pub async fn request(
        &self,
        path: &str,
        body: Option<Value>,
        key: Option<&str>,
        budget: usize,
        user: Option<&str>,
    ) -> Answer {
        let mut builder = Request::builder().uri(path).header(
            header::HOST,
            &self.origin[url::Position::BeforeHost..url::Position::AfterPort],
        );
        if let Some(token) = &self.bearer {
            builder = builder.header(header::AUTHORIZATION, token)
        }
        if let Some(k) = key {
            builder = builder.header("idempotency-key", k)
        }
        if let Some(id) = user {
            builder = builder.header("x-telegram-user", id)
        }
        if user.is_some() && body.is_some() {
            builder = builder.method("PATCH")
        } else if key.is_some() || body.is_some() {
            builder = builder.method("POST")
        }
        if body.is_some() {
            builder = builder.header(header::CONTENT_TYPE, "application/json")
        }
        let req = builder
            .body(body.map_or_else(Body::empty, |v| Body::from(v.to_string())))
            .ok()?;
        let host = self.origin.host_str()?.trim_matches(['[', ']']);
        let port = self.origin.port_or_known_default()?;
        timeout(self.timeout, async {
            let stream = TcpStream::connect((host, port)).await.ok()?;
            if let Some(connector) = &self.tls {
                let server = ServerName::try_from(host.to_owned()).ok()?;
                exchange(connector.connect(server, stream).await.ok()?, req, budget).await
            } else {
                exchange(stream, req, budget).await
            }
        })
        .await
        .ok()?
    }
}

async fn exchange(
    stream: impl AsyncRead + AsyncWrite + Unpin,
    req: Request<Body>,
    budget: usize,
) -> Answer {
    let (mut sender, connection) = http1::handshake(TokioIo::new(stream)).await.ok()?;
    // Poll the connection in this task so a deadline also cancels all socket I/O.
    let response = async {
        let res = sender.send_request(req).await.ok()?;
        let status = res.status();
        let bytes = if budget == 0 {
            vec![]
        } else {
            to_bytes(Body::new(res.into_body()), budget)
                .await
                .ok()?
                .to_vec()
        };
        Some((status, bytes))
    };
    tokio::pin!(response);
    tokio::select! {
        result=&mut response=>result,
        _=connection=>response.await,
    }
}
