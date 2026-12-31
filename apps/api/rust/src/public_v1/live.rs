//! One process subscription, one shared latest view per pool/interval.
//! Each socket remembers only its last sent revision and state per key.
use super::{
    Client, REQUEST_LIMIT, Settings, State, account, candles, chain_id, path::PoolPath, session,
    unix_seconds,
};
use axum::{
    Extension,
    extract::{
        self, Path,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::time::{Instant, MissedTickBehavior, interval, timeout};

mod hub;
mod limits;
mod snapshot;
use hub::Feed;
pub(super) use hub::Hub;
pub(super) use limits::{Attention, Limits};

const MAX_TOPICS: usize = 50;
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Subscribe {
        topic: String,
        interval: String,
        screen: String,
        visible: bool,
    },
    Resync {
        topic: String,
    },
    Unsubscribe {
        topic: String,
    },
}

pub(super) async fn upgrade(
    extract::State(state): extract::State<State>,
    headers: HeaderMap,
    client: Option<Extension<Client>>,
    hub: Option<Extension<Arc<Hub>>>,
    ws: WebSocketUpgrade,
) -> Response {
    if headers.get(header::ORIGIN).and_then(|v| v.to_str().ok())
        != Some(state.web.origin().ascii_serialization().as_str())
        || headers.get_all(header::ORIGIN).iter().count() != 1
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let (Some(Extension(Client(ip))), Some(Extension(hub))) = (client, hub) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    if !hub.ready.load(Ordering::Acquire) || hub.draining.load(Ordering::Acquire) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let caller = if let Some(accounts) = &state.accounts {
        match timeout(REQUEST_LIMIT, account::carried(&state, accounts, &headers)).await {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => return e.into_response(),
            Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
        }
    } else {
        None
    };
    let settings = state.settings.now();
    let limits = &settings.live;
    let Some(permit) = hub.reserve(ip, caller.as_ref().map(|c| c.principal.clone()), limits) else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    ws.max_frame_size(limits.max_frame_bytes)
        .max_message_size(limits.max_frame_bytes)
        .write_buffer_size(0)
        .max_write_buffer_size(limits.slow.hard_bytes)
        .on_upgrade(move |socket| async move {
            let _held = permit;
            let _ = serve(socket, state, hub, caller).await;
        })
}
struct Subscription {
    feed: Arc<Feed>,
    visible: bool,
    generation: u64,
    revision: u64,
    last: Option<Arc<Value>>,
}
impl Subscription {
    fn frame(&mut self, topic: &str, next: Arc<Value>, at: i64) -> Option<Value> {
        if self.last.as_deref() == Some(next.as_ref()) {
            return None;
        }
        self.revision += 1;
        let mut frame = json!({"topic":topic,"asOf":at,"revision":self.revision});
        let before = self.last.replace(next.clone());
        if let Some(old) = before
            && let Some(swaps) = added(&old["swaps"], &next["swaps"])
        {
            frame["type"] = json!("delta");
            for key in ["price", "priceUsd", "candle", "liquidityRevision"] {
                if old[key] != next[key] {
                    frame[key] = next[key].clone()
                }
            }
            if !swaps.is_empty() {
                frame["swaps"] = Value::Array(swaps);
            }
        } else {
            frame["type"] = json!("snapshot");
            frame["state"] = next.as_ref().clone();
        }
        Some(frame)
    }
}
// Only a strict prefix of new trades can be appended by the browser. A
// rollback, a changed trade or losing the overlap requires a full snapshot.
fn added(previous: &Value, next: &Value) -> Option<Vec<Value>> {
    let a = previous.as_array()?;
    let b = next.as_array()?;
    if a.is_empty() {
        return Some(b.clone());
    }
    let index = b.iter().position(|v| v == &a[0])?;
    if b[index..] != a[..a.len().min(50 - index)] {
        return None;
    }
    Some(b[..index].to_vec())
}
async fn resolve(state: &State, hub: &Hub, topic: &str, asked: &str) -> Result<Arc<Feed>, ()> {
    if topic.len() > 400 {
        return Err(());
    }
    let (interval, length) = candles::INTERVALS
        .into_iter()
        .find(|(i, _)| *i == asked)
        .ok_or(())?;
    let parts: Vec<_> = topic.split('/').collect();
    let ["pool", slug, protocol, variant, deployment, key] = parts.as_slice() else {
        return Err(());
    };
    let slug = super::chain_slug(chain_id(slug).ok_or(())?).map_err(|_| ())?;
    let parts = [
        ("chain", slug),
        ("protocol", *protocol),
        ("variant", *variant),
        ("deployment", *deployment),
        ("poolKey", *key),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_owned(), v.to_owned()))
    .collect();
    let (path, _) = PoolPath::parse(Ok(Path(parts))).map_err(|_| ())?;
    let pool = path.find(&state.store).await.map_err(|_| ())?;
    hub.feed(pool.pool_id, slug, interval, length)
}
async fn send(socket: &mut WebSocket, message: Message, limits: &Limits) -> Result<(), ()> {
    if matches!(&message,Message::Text(text) if text.len()>limits.slow.hard_bytes) {
        return Err(());
    }
    timeout(
        Duration::from_millis(limits.slow.soft_ms),
        socket.send(message),
    )
    .await
    .map_err(|_| ())?
    .map_err(|_| ())
}
async fn error(socket: &mut WebSocket, limits: &Limits, topic: &str, code: &str) -> Result<(), ()> {
    let mut frame = json!({"type":"error","code":code,"message":"Cannot subscribe to this topic"});
    if topic.len() <= 400
        && topic.starts_with("pool/")
        && topic.split('/').count() == 6
        && !topic.split('/').any(str::is_empty)
    {
        frame["topic"] = json!(topic)
    }
    send(socket, Message::Text(frame.to_string().into()), limits).await
}
impl Subscription {
    async fn update(
        &mut self,
        topic: &str,
        state: &State,
        hub: &Hub,
        tick: u64,
    ) -> Result<Option<Value>, ()> {
        let settings = state.settings.now();
        if self.visible {
            hub.hold(&self.feed, &settings.attention).await?;
        } else if self.last.is_some() && !tick.is_multiple_of(settings.live.hidden_every_ticks) {
            return Ok(None);
        }
        let generation = self.feed.generation();
        let ttl = Duration::from_millis(settings.attention.heartbeat_ms);
        // Renew even in a quiet pool so an exact reading can turn stale and
        // an interrupted publisher cannot freeze the page indefinitely.
        if self.generation == generation && !self.feed.expired(ttl) {
            return Ok(None);
        }
        let next = self.feed.view(state, generation, ttl).await?;
        self.generation = generation;
        Ok(self.frame(topic, next, unix_seconds().map_err(|_| ())?))
    }
}

async fn command(
    request: Request,
    socket: &mut WebSocket,
    state: &State,
    hub: &Hub,
    topics: &mut HashMap<String, Subscription>,
) -> Result<(), ()> {
    let limits = &state.settings.now().live;
    match request {
        Request::Unsubscribe { topic } => {
            topics.remove(&topic);
        }
        Request::Resync { topic } => {
            if let Some(s) = topics.get_mut(&topic) {
                s.last = None;
                s.generation = 0;
            } else {
                error(socket, limits, &topic, "not_subscribed").await?;
            }
        }
        Request::Subscribe {
            topic,
            interval,
            screen,
            visible,
        } => {
            if screen != "workstation" {
                return Err(());
            }
            if topics.len() >= MAX_TOPICS && !topics.contains_key(&topic) {
                return error(socket, limits, &topic, "too_many_topics").await;
            }
            let Ok(Ok(feed)) = timeout(REQUEST_LIMIT, resolve(state, hub, &topic, &interval)).await
            else {
                return error(socket, limits, &topic, "unavailable").await;
            };
            topics.insert(
                topic,
                Subscription {
                    feed,
                    visible,
                    generation: 0,
                    revision: 0,
                    last: None,
                },
            );
        }
    }
    Ok(())
}

async fn serve(
    mut socket: WebSocket,
    state: State,
    hub: Arc<Hub>,
    caller: Option<account::Caller>,
) -> Result<(), ()> {
    let settings = state.settings.now();
    let limits = &settings.live;
    let mut topics = HashMap::<String, Subscription>::new();
    let mut tick = interval(Duration::from_millis(limits.tick_ms));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut ping = interval(Duration::from_millis(limits.ping_interval_ms));
    ping.set_missed_tick_behavior(MissedTickBehavior::Skip);
    ping.tick().await;
    let expires = Instant::now() + Duration::from_millis(limits.max_life_ms);
    let mut pong = true;
    let mut frames = 0;
    let mut window = Instant::now();
    let mut ticks = 0u64;
    send(
        &mut socket,
        Message::Text(r#"{"type":"hello"}"#.into()),
        limits,
    )
    .await?;
    loop {
        if hub.draining.load(Ordering::Acquire) || !hub.ready.load(Ordering::Acquire) {
            return Err(());
        }
        let frame = tokio::select! {
            _ = tokio::time::sleep_until(expires) => return Ok(()),
            _ = ping.tick() => {
                if !pong { return Err(()) }
                if let (Some(c),Some(a))=(&caller,&state.accounts) {
                    let gate=&state.settings.now().gate;
                    let check=session::find(&a.writer,gate,c.token_hash.clone());
                    if !matches!(timeout(REQUEST_LIMIT,check).await,
                        Ok(Ok(session::Session::Live(ref next))) if next.principal==c.principal) {
                        return Err(())
                    }
                }
                send(&mut socket,Message::Ping(Default::default()),limits).await?;
                pong=false;
                continue
            }
            frame = socket.recv() => frame,
            _ = tick.tick() => {
                ticks=ticks.wrapping_add(1);
                for (topic,s) in &mut topics {
                    let update=s.update(topic,&state,&hub,ticks);
                    if let Some(frame)=timeout(REQUEST_LIMIT,update).await.map_err(|_|())?? {
                        send(&mut socket,Message::Text(frame.to_string().into()),limits).await?;
                    }
                }
                continue
            }
        };
        if window.elapsed() >= Duration::from_secs(1) {
            frames = 0;
            window = Instant::now();
        }
        frames += 1;
        if frames > limits.max_frames_per_second {
            return Err(());
        }
        let text = match frame {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Pong(_))) => {
                pong = true;
                continue;
            }
            Some(Ok(Message::Ping(_))) => continue,
            _ => return Ok(()),
        };
        let request = serde_json::from_str::<Request>(&text).map_err(|_| ())?;
        command(request, &mut socket, &state, &hub, &mut topics).await?;
    }
}
#[cfg(test)]
mod tests;
