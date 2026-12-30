//! Alloy owns serialization, response matching, batching and bounded retries.
//! HTTP stays behind the same DNS, redirect and body guards as other providers.
use super::*;
use crate::evm::budget::{Policy, Shared};
use alloy_json_rpc::{RequestPacket, ResponsePacket};
use alloy_rpc_client::RpcClient;
use alloy_transport::{
    TransportError, TransportErrorKind as Kind, TransportFut, TransportResult,
    layers::RetryBackoffLayer,
};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use tower::{Layer, service_fn};

fn invalid() -> TransportError {
    Kind::custom_str("invalid RPC response")
}
fn checked(packet: &RequestPacket, bytes: &[u8]) -> TransportResult<ResponsePacket> {
    // Alloy accepts unknown fields, including a mismatched protocol version.
    #[derive(serde::Deserialize)]
    struct Version<'a> {
        jsonrpc: &'a str,
    }
    let valid = match packet {
        RequestPacket::Single(_) => {
            serde_json::from_slice::<Version>(bytes).is_ok_and(|v| v.jsonrpc == "2.0")
        }
        RequestPacket::Batch(_) => serde_json::from_slice::<Vec<Version>>(bytes)
            .is_ok_and(|v| v.iter().all(|v| v.jsonrpc == "2.0")),
    };
    if !valid {
        return Err(invalid());
    }
    let replies: ResponsePacket = serde_json::from_slice(bytes).map_err(|_| invalid())?;
    let entries = match (&packet, &replies) {
        (RequestPacket::Single(_), ResponsePacket::Single(one)) => std::slice::from_ref(one),
        (RequestPacket::Batch(_), ResponsePacket::Batch(many)) => many.as_slice(),
        _ => return Err(invalid()),
    };
    if packet.len() != entries.len()
        || packet
            .requests()
            .iter()
            .any(|r| entries.iter().filter(|v| v.id == *r.id()).count() != 1)
    {
        return Err(invalid());
    }
    Ok(replies)
}
fn answer(packet: &RequestPacket, status: u16, body: &[u8]) -> TransportResult<ResponsePacket> {
    if (200..300).contains(&status) {
        return checked(packet, body);
    }
    let reason = if status == 400
        && let RequestPacket::Single(request) = packet
        && let Ok(reply) = checked(packet, body)
        && let Some(message) = reply.first_error_message()
    {
        match limit(request.method(), &message.trim().to_ascii_lowercase()) {
            Some(Fault::Range) => "range",
            Some(Fault::Refused) => "size",
            _ => "",
        }
    } else {
        ""
    };
    Err(Kind::http_error(status, reason.into()))
}
fn fault(method: &str, err: TransportError) -> Fault {
    match err {
        TransportError::Transport(Kind::HttpError(e)) => match e.status {
            413 => Fault::Refused,
            401..=403 => Fault::Fatal,
            429 => Fault::Shed(60_000),
            400 if e.body == "range" => Fault::Range,
            400 if e.body == "size" => Fault::Refused,
            _ => Fault::Provider,
        },
        TransportError::ErrorResp(e) => {
            classify(method, e.code, &e.message.trim().to_ascii_lowercase())
        }
        _ => Fault::Provider,
    }
}
#[derive(Clone)]
pub(super) struct Route {
    client: RpcClient,
    runtime: Handle,
}
impl Route {
    pub fn send(&self, method: &str, params: Vec<Value>) -> Vec<std::result::Result<Value, Fault>> {
        let n = params.len();
        let client = self.client.clone();
        let name = method.to_owned();
        let fault = |e| fault(method, e);
        let (tx, rx) = mpsc::sync_channel(1);
        self.runtime.spawn(async move {
            let _ = tx.send(requests(client, name, params).await);
        });
        match rx.recv() {
            Ok(Ok(answers)) => answers.into_iter().map(|v| v.map_err(fault)).collect(),
            result => {
                let reason = result
                    .ok()
                    .and_then(|v| v.err())
                    .map_or(Fault::Provider, fault);
                vec![Err(reason); n]
            }
        }
    }
}
async fn requests(
    client: RpcClient,
    method: String,
    params: Vec<Value>,
) -> TransportResult<Vec<TransportResult<Value>>> {
    if params.len() == 1 {
        return Ok(vec![client.request(method, &params[0]).await]);
    }
    let mut batch = client.new_batch();
    let mut waits = vec![];
    for param in &params {
        waits.push(batch.add_call::<_, Value>(method.clone(), param)?);
    }
    batch.send().await?;
    let mut answers = vec![];
    for wait in waits {
        answers.push(wait.await);
    }
    Ok(answers)
}
impl Rpc {
    pub(crate) fn metered(
        mut self,
        runtime: Handle,
        policy: Policy,
        bucket: Shared,
        stop: Arc<AtomicBool>,
    ) -> Self {
        self.width = self.width.min(policy.batch_size);
        self.secondary_width = self.secondary_width.min(policy.batch_size);
        let http = Arc::new(Client::new(policy.batch_size));
        for node in &mut self.operators {
            let url = node.url.clone();
            let bucket = bucket.clone();
            let http = http.clone();
            let stop = stop.clone();
            let service = service_fn(move |packet: RequestPacket| -> TransportFut<'static> {
                let mut req = Request::get(&url, &["application/json", "application/json-rpc"]);
                req.timeout = Duration::from_millis(policy.request_ms);
                req.max_bytes = 64 << 20;
                if let RequestPacket::Single(r) = &packet
                    && matches!(r.method(), "eth_getLogs" | "eth_call")
                {
                    req.refusal_bytes = 4096;
                }
                req.max_redirects = 0;
                req.headers
                    .push(("content-type".into(), "application/json".into()));
                let http = http.clone();
                let bucket = bucket.clone();
                let stop = stop.clone();
                Box::pin(async move {
                    req.body = Some(serde_json::to_string(&packet).map_err(|_| invalid())?);
                    loop {
                        if stop.load(Ordering::Acquire) {
                            return Err(Kind::backend_gone());
                        }
                        let wait = bucket
                            .lock()
                            .map_err(|_| invalid())?
                            .charge(packet.len() as u64, Instant::now());
                        if wait == 0 {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(wait.min(policy.retry_ms))).await;
                    }
                    let response = http.guarded_fetch(req).await.map_err(|e| match e {
                        Error::TooLarge => Kind::http_error(413, String::new()),
                        _ => Kind::custom_str("guarded fetch failed"),
                    })?;
                    answer(&packet, response.status, &response.body)
                })
            });
            let retry = RetryBackoffLayer::new(1, policy.retry_ms, policy.burst * 20);
            node.route = Some(Route {
                runtime: runtime.clone(),
                client: RpcClient::new(retry.layer(service), false),
            });
        }
        self
    }
}
#[cfg(test)]
mod limits;
#[cfg(test)]
mod tests;
