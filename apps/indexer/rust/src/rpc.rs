//! One route per chain/channel. The synchronous engine runs on its own
//! thread. Only the guarded client on the process runtime performs HTTP.
use crate::evm::{Endpoint, Failure};
use invictus_providers::http::{Client, Error, Request, Response};
use serde_json::{Value, json};
use std::{
    sync::{Arc, mpsc},
    time::Duration,
};
use tokio::runtime::Handle;
mod transport;

type Result<T> = std::result::Result<T, Failure>;
type Pending = mpsc::Receiver<std::result::Result<Arc<Response>, Error>>;
type SendRequest = Box<dyn Fn(Request) -> Pending + Send>;

#[derive(Default, Clone)]
struct Circuit {
    until: u64,
    faults: u8,
}
#[derive(Clone)]
pub struct Operator {
    route: Option<transport::Route>,
    id: String,
    url: String,
    disabled: u64,
    classes: [Circuit; 3],
}
impl Operator {
    pub fn new(id: String, url: String) -> std::result::Result<Self, &'static str> {
        let host = authority(&url)?;
        if id.is_empty()
            || id.len() > 32
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || host.is_empty()
        {
            return Err("invalid operator");
        }
        Ok(Self {
            route: None,
            id,
            url,
            disabled: 0,
            classes: Default::default(),
        })
    }
    pub fn same_host(&self, other: &Self) -> bool {
        authority(&self.url)
            .ok()
            .zip(authority(&other.url).ok())
            .is_none_or(|(a, b)| a.eq_ignore_ascii_case(b))
    }
}
fn authority(url: &str) -> std::result::Result<&str, &'static str> {
    let invalid = "invalid RPC configuration";
    if url.len() > 2048
        || url.contains(['\\', '#'])
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid);
    }
    let host = url
        .strip_prefix("https://")
        .and_then(|s| s.split(['/', '?']).next())
        .ok_or(invalid)?;
    let host = host
        .strip_suffix(":443")
        .unwrap_or(host)
        .trim_end_matches('.');
    if host.len() > 253
        || !host.contains('.')
        || host.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || host.parse::<std::net::IpAddr>().is_ok()
    {
        return Err(invalid);
    }
    Ok(host)
}
pub struct Rpc {
    operators: Vec<Operator>,
    width: usize,
    secondary_width: usize,
    send: SendRequest,
    now: Arc<dyn Fn() -> u64 + Send + Sync>,
}
#[derive(Clone, Copy)]
enum Fault {
    Provider,
    Refused,
    /// The node answers logs of fewer blocks only.
    Range,
    Fatal,
    Shed(u64),
    Lag,
}
fn envelope(
    response: &Response,
    method: &str,
    params: &Value,
) -> std::result::Result<Value, Fault> {
    use Fault::*;
    match response.status {
        429 => return Err(Shed(response.retry_after_s.unwrap_or(60).min(300) * 1000)),
        401..=403 => return Err(Fatal),
        413 => return Err(Refused),
        200..=299 => (),
        _ => return Err(Provider),
    }
    let mut body: Value = serde_json::from_slice(&response.body).map_err(|_| Provider)?;
    if body.get("jsonrpc").is_some_and(|v| v != "2.0") || body.get("id").is_some_and(|v| v != 0) {
        return Err(Provider);
    }
    if let Some(error) = body.get("error") {
        if body.get("result").is_some() {
            return Err(Provider);
        }
        let code = error["code"].as_i64().ok_or(Provider)?;
        let message = error["message"]
            .as_str()
            .ok_or(Provider)?
            .trim()
            .to_ascii_lowercase();
        if method == "getBlock" && matches!(code, -32007 | -32009) {
            let skipped = format!("slot {} was skipped", params[0]);
            if message
                .strip_prefix(&skipped)
                .is_some_and(|tail| matches!(tail, "" | "." | "!"))
            {
                return Ok(Value::Null);
            }
        }
        if method == "getSignaturesForAddress" && code == -32016 {
            return Err(Lag);
        }
        return Err(classify(method, code, &message));
    }
    body.get_mut("result").map(Value::take).ok_or(Provider)
}
fn limit(method: &str, message: &str) -> Option<Fault> {
    let mentions = |words: &[&str]| words.iter().any(|s| message.contains(s));
    if method == "eth_getLogs" {
        let over = message
            .strip_prefix("ranges over ")
            .and_then(|s| s.split_once(" blocks are not supported"))
            .is_some_and(|(n, _)| n.parse::<u64>().is_ok());
        if over
            || mentions(&[
                "exceed maximum block range",
                "block range exceeds maximum",
                "block range limit exceeded",
                "block range too wide",
                "block range is too wide",
            ])
        {
            return Some(Fault::Range);
        }
        if mentions(&[
            "too many results",
            "query returned more than",
            "max results exceeded",
            "response size limit exceeded",
        ]) {
            return Some(Fault::Refused);
        }
    }
    if method == "eth_call"
        && mentions(&[
            "gas required exceeds",
            "exceeds block gas limit",
            "gas limit exceeds",
            "gas cap exceeded",
            "gas exceeds the configured cap",
        ])
    {
        return Some(Fault::Refused);
    }
    None
}
fn classify(method: &str, code: i64, message: &str) -> Fault {
    use Fault::*;
    if let Some(fault) = limit(method, message) {
        return fault;
    }
    let mentions = |words: &[&str]| words.iter().any(|s| message.contains(s));
    if method != "eth_getLogs"
        && (matches!(code, 3 | -32600 | -32602 | -32700 | -32005)
            || mentions(&[
                "revert",
                "out of gas",
                "gas required exceeds",
                "too many results",
                "query returned more than",
                "response size",
                "block range",
            ]))
    {
        Refused
    } else if mentions(&[
        "unauthorised",
        "unauthorized",
        "forbidden",
        "invalid key",
        "api key",
        "quota",
        "credits",
        "payment required",
        "out of cu",
        "out of compute",
        "max usage",
        "usage limit",
    ]) {
        Fatal
    } else if matches!(code, -32601 | -32004) {
        Shed(900_000)
    } else {
        Provider
    }
}
impl Rpc {
    pub fn guarded(
        operators: Vec<Operator>,
        backfill: bool,
        headers: usize,
        secondary: usize,
        handle: Handle,
        now: Arc<dyn Fn() -> u64 + Send + Sync>,
    ) -> Self {
        let cap = if backfill { 4 } else { 16 };
        let client = Arc::new(Client::new(cap));
        let send = Box::new(move |request| {
            let (tx, rx) = mpsc::sync_channel(1);
            let client = client.clone();
            handle.spawn(async move {
                let _ = tx.send(client.guarded_fetch(request).await);
            });
            rx
        });
        Self {
            operators,
            width: headers.clamp(1, cap),
            secondary_width: secondary.clamp(1, cap),
            send,
            now,
        }
    }
    /// At most one batch is active. Unsent requests remain with the caller.
    /// Preserve order and retry only rejected answers, including parse errors.
    pub(crate) fn batch<T>(
        &mut self,
        method: &str,
        inputs: &[Value],
        parse: impl Fn(usize, &Value) -> Result<T>,
    ) -> Result<Vec<T>> {
        let class = match method {
            "eth_getBlockByNumber" => 0,
            "eth_call" | "eth_getTransactionReceipt" | "getMultipleAccounts" => 1,
            _ => 2,
        };
        let mut results: Vec<Option<T>> = (0..inputs.len()).map(|_| None).collect();
        for node in &mut self.operators {
            let circuit = &mut node.classes[class];
            let now = (self.now)();
            if now < node.disabled.max(circuit.until) {
                continue;
            }
            let missing = results
                .iter()
                .enumerate()
                .filter_map(|(i, r)| r.is_none().then_some(i))
                .collect::<Vec<_>>();
            if missing.is_empty() {
                break;
            }
            let mut rest = missing.as_slice();
            while !rest.is_empty() {
                if (self.now)() < node.disabled.max(circuit.until) {
                    break;
                }
                let width = if circuit.faults >= 4 {
                    1
                } else if matches!(method, "eth_getLogs" | "eth_getTransactionReceipt") {
                    self.secondary_width
                } else {
                    self.width
                };
                let (chunk, next) = rest.split_at(rest.len().min(width));
                rest = next;
                let answers = if let Some(route) = &node.route {
                    route.send(method, chunk.iter().map(|&i| inputs[i].clone()).collect())
                } else {
                    let pending = chunk
                        .iter()
                        .map(|&i| {
                            let mut request = Request::get(
                                &node.url,
                                &["application/json", "application/json-rpc"],
                            );
                            request.max_bytes = 64 << 20;
                            request.timeout = Duration::from_secs(12);
                            request.max_redirects = 0;
                            request
                                .headers
                                .push(("content-type".into(), "application/json".into()));
                            request.body = Some(
                                json!({"jsonrpc":"2.0","id":0,"method":method,"params":inputs[i]})
                                    .to_string(),
                            );
                            (i, (self.send)(request))
                        })
                        .collect::<Vec<_>>();
                    pending
                        .into_iter()
                        .map(|(i, rx)| match rx.recv_timeout(Duration::from_secs(12)) {
                            Ok(Ok(r)) => envelope(&r, method, &inputs[i]),
                            Ok(Err(Error::TooLarge)) if class == 1 => Err(Fault::Refused),
                            _ => Err(Fault::Provider),
                        })
                        .collect()
                };
                for (&i, answer) in chunk.iter().zip(answers) {
                    let answer = answer.and_then(|v| {
                        parse(i, &v).map_err(|e| {
                            if e == Failure::TooLarge {
                                Fault::Refused
                            } else {
                                Fault::Provider
                            }
                        })
                    });
                    let now = (self.now)();
                    match answer {
                        Ok(value) => {
                            results[i] = Some(value);
                            circuit.faults = 0;
                        }
                        Err(Fault::Refused) => {
                            circuit.faults = 0;
                            return Err(Failure::TooLarge);
                        }
                        Err(Fault::Range) => {
                            circuit.faults = 0;
                            eprintln!("operator {} refused a log range as too wide", node.id);
                            return Err(Failure::TooWide);
                        }
                        Err(Fault::Lag) => (),
                        Err(Fault::Shed(ms)) => circuit.until = now.saturating_add(ms),
                        Err(Fault::Fatal) => {
                            node.disabled = now.saturating_add(900_000);
                            eprintln!("operator {} disabled", node.id);
                        }
                        Err(Fault::Provider) => {
                            circuit.faults = circuit.faults.saturating_add(1);
                            if circuit.faults >= 4 {
                                circuit.until = now.saturating_add(60_000);
                                eprintln!("operator {} circuit open", node.id);
                            }
                        }
                    }
                }
            }
        }
        results
            .into_iter()
            .map(|v| v.ok_or(Failure::Unavailable))
            .collect()
    }
}
impl Endpoint for Rpc {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value> {
        self.checked(method, params, |v| Ok(v.clone()))
    }
    fn checked<T>(
        &mut self,
        method: &str,
        params: &Value,
        parse: impl Fn(&Value) -> Result<T>,
    ) -> Result<T> {
        self.batch(method, std::slice::from_ref(params), |_, v| parse(v))?
            .pop()
            .ok_or(Failure::Invalid)
    }
    fn checked_batch<T>(
        &mut self,
        method: &str,
        inputs: &[Value],
        parse: impl Fn(usize, &Value) -> Result<T>,
    ) -> Result<Vec<T>> {
        self.batch(method, inputs, parse)
    }
}
#[cfg(test)]
mod tests;
