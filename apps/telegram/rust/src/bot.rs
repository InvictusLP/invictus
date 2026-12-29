use crate::{
    Service,
    http::{Answer, Client},
    screens,
};
use axum::http::StatusCode;
use invictus_telegram::delivery::{Delivery, PAGE_BYTES, delivery_page};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    sync::Arc,
    time::Duration,
};
use tokio::{
    sync::{Mutex, watch},
    task::JoinSet,
    time::{Instant, sleep, sleep_until},
};

pub struct Bot {
    pub client: Client,
    pub token: String,
}

pub enum ResultKind {
    Sent,
    Dropped,
    /// Telegram refuses this body: the same request can never succeed.
    Rejected,
    Retry(Duration),
    Limited(Duration),
}

pub fn classify(answer: Answer) -> ResultKind {
    let fallback = ResultKind::Retry(Duration::from_secs(30));
    let Some((status, body)) = answer else {
        return fallback;
    };
    let value = serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null);
    if status.is_success() && value["ok"] == true {
        return ResultKind::Sent;
    }
    let description = value["description"].as_str().unwrap_or_default();
    match status {
        StatusCode::FORBIDDEN => ResultKind::Dropped,
        StatusCode::BAD_REQUEST if description == "Bad Request: chat not found" => {
            ResultKind::Dropped
        }
        StatusCode::BAD_REQUEST => ResultKind::Rejected,
        StatusCode::TOO_MANY_REQUESTS => {
            if let Some(n) = value["parameters"]["retry_after"]
                .as_f64()
                .filter(|n| *n > 0.)
            {
                return ResultKind::Limited(Duration::from_secs_f64(n.min(300.)));
            }
            ResultKind::Limited(Duration::from_secs(30))
        }
        _ => fallback,
    }
}

impl Bot {
    pub async fn call(&self, method: &str, body: Value) -> ResultKind {
        classify(self.request(method, body).await)
    }
    pub async fn request(&self, method: &str, body: Value) -> Answer {
        let answer = self
            .client
            .call(
                &format!("/bot{}/{method}", self.token),
                Some(body),
                None,
                65536,
            )
            .await;
        if method == "sendMessage" && matches!(answer, Some((StatusCode::BAD_REQUEST, _))) {
            eprintln!("Telegram rejected message: bad request");
        }
        answer
    }
}

// The free tier allows about 30 sends/s globally and one per second in a private chat.
// Keep only active slots, never hold the lock across a timer or network call.
#[derive(Default)]
pub struct Limits {
    next: Option<Instant>,
    chats: HashMap<String, Instant>,
    paused: Option<Instant>,
    retries: HashMap<String, Instant>,
}

impl Service {
    pub async fn slot(&self, chat: &str) -> bool {
        loop {
            let wait = {
                let mut limits = self.limits.lock().await;
                let now = Instant::now();
                if limits.paused.is_some_and(|t| t > now) {
                    return false;
                }
                limits.chats.retain(|_, t| *t > now);
                let until = limits.chats.get(chat).copied().max(limits.next);
                if let Some(t) = until.filter(|t| *t > now) {
                    t
                } else {
                    limits.next = Some(now + Duration::from_millis(34));
                    limits
                        .chats
                        .insert(chat.into(), now + Duration::from_secs(1));
                    return true;
                }
            };
            sleep_until(wait).await
        }
    }

    pub async fn pause(&self, delay: Duration) {
        let mut limits = self.limits.lock().await;
        limits.paused = limits.paused.max(Some(Instant::now() + delay));
    }

    pub async fn unreachable(&self, user: &str, event: &str) {
        let key = format!("unreachable-{event}");
        if !matches!(
            self.api
                .request("/v1/telegram/unreachable", None, Some(&key), 0, Some(user))
                .await,
            Some((StatusCode::NO_CONTENT | StatusCode::NOT_FOUND, _))
        ) {
            // A permanent Telegram refusal must still be acknowledged.
            eprintln!("Could not mark the Telegram chat unreachable");
        }
    }
    async fn send(&self, item: &Delivery) -> ResultKind {
        let Some(bot) = &self.bot else {
            return ResultKind::Retry(self.config.poll);
        };
        {
            let mut limits = self.limits.lock().await;
            limits.retries.retain(|_, t| *t > Instant::now());
            if limits.retries.contains_key(item.telegram_user()) {
                return ResultKind::Retry(Duration::ZERO);
            }
        }
        for plain in [false, true] {
            if !self.slot(item.telegram_user()).await {
                return ResultKind::Retry(self.config.poll);
            }
            match bot
                .call(
                    "sendMessage",
                    screens::delivery(&self.config.web, item, plain),
                )
                .await
            {
                ResultKind::Dropped => {
                    self.unreachable(item.telegram_user(), item.id()).await;
                    return ResultKind::Dropped;
                }
                ResultKind::Rejected => continue,
                outcome => return outcome,
            }
        }
        // Refused as plain text too. Kept pending, it would block this chat and, in numbers, fill the page for
        // everyone; the alert stays in the user's inbox on the web.
        ResultKind::Dropped
    }
}

#[derive(Default)]
struct Sent(VecDeque<String>);
impl Sent {
    fn remember(&mut self, id: &str) {
        if self.0.len() == 1000 {
            self.0.pop_front();
        }
        self.0.push_back(id.to_owned());
    }
}

async fn pass(service: Arc<Service>, sent: Arc<Mutex<Sent>>) -> Option<Duration> {
    let (status, bytes) = service
        .api
        .call("/v1/telegram/deliveries?limit=20", None, None, PAGE_BYTES)
        .await?;
    let page = Arc::new(delivery_page(status, &bytes).ok()?);
    // One task per chat, bounded by the validated page. Each task preserves FIFO order.
    let mut chats = Vec::<Vec<usize>>::new();
    for (i, item) in page.items().iter().enumerate() {
        if let Some(indices) = chats
            .iter_mut()
            .find(|ids| page.items()[ids[0]].telegram_user() == item.telegram_user())
        {
            indices.push(i);
        } else {
            chats.push(vec![i])
        }
    }
    let mut tasks = JoinSet::new();
    for indices in chats {
        let (s, p, m) = (service.clone(), page.clone(), sent.clone());
        tasks.spawn(async move {
            for i in indices {
                let item = &p.items()[i];
                let id = item.id();
                let known = m.lock().await.0.iter().any(|v| v == id);
                if !known {
                    match s.send(item).await {
                        ResultKind::Sent => m.lock().await.remember(id),
                        ResultKind::Dropped => eprintln!("Delivery dropped: refused by Telegram"),
                        ResultKind::Retry(wait) => {
                            if !wait.is_zero() {
                                let mut limits = s.limits.lock().await;
                                limits
                                    .retries
                                    .insert(item.telegram_user().into(), Instant::now() + wait);
                            }
                            return None;
                        }
                        ResultKind::Limited(wait) => {
                            s.pause(wait).await;
                            return Some(wait);
                        }
                        ResultKind::Rejected => return None,
                    }
                }
                match s
                    .api
                    .call(
                        &format!("/v1/telegram/deliveries/{id}/ack"),
                        None,
                        Some(&format!("ack-{id}")),
                        0,
                    )
                    .await
                {
                    Some((StatusCode::NO_CONTENT | StatusCode::NOT_FOUND, _)) => {
                        m.lock().await.0.retain(|v| v != id)
                    }
                    None => {
                        eprintln!("Acknowledgement unavailable");
                        break;
                    }
                    _ => eprintln!("Acknowledgement rejected"),
                }
            }
            None
        });
    }
    let mut delay = service.config.poll;
    while let Some(outcome) = tasks.join_next().await {
        if let Some(wait) = outcome.ok()? {
            delay = delay.max(wait)
        }
    }
    Some(delay)
}

pub async fn run(service: Arc<Service>, mut stop: watch::Receiver<bool>) {
    if service.bot.is_none() {
        return;
    }
    let sent = Arc::new(Mutex::new(Sent::default()));
    while !*stop.borrow() {
        let delay = pass(service.clone(), sent.clone())
            .await
            .unwrap_or_else(|| {
                eprintln!("Delivery pass failed");
                service.config.poll
            });
        tokio::select! {_=stop.changed()=>break,_=sleep(delay)=>{}}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn outcomes() {
        let vectors: Value =
            serde_json::from_str(include_str!("../tests/fixtures/vectors.json")).unwrap();
        for row in vectors["sends"].as_array().unwrap() {
            let answer=row[0].as_u64().map(|s|{
                let body=json!({"ok":s==200,"description":"Forbidden: bot was blocked by the user","parameters":{"retry_after":row[1]}});
                (StatusCode::from_u16(s as u16).unwrap(),body.to_string().into_bytes())
            });
            let result = match classify(answer) {
                ResultKind::Sent => json!({"kind":"sent"}),
                ResultKind::Dropped => json!({"kind":"dropped"}),
                ResultKind::Retry(d) | ResultKind::Limited(d) => {
                    json!({"kind":"retry","afterMs":d.as_millis()})
                }
                ResultKind::Rejected => json!({"kind":"rejected"}),
            };
            if row[0] == 400 {
                assert_eq!(result["kind"], "rejected")
            } else {
                assert_eq!(result, row[2])
            }
        }
    }
    #[test]
    fn bounds_failed_acks() {
        let mut sent = Sent::default();
        for i in 0..1002 {
            sent.remember(&i.to_string())
        }
        assert_eq!(sent.0.len(), 1000);
        assert_eq!(sent.0[0], "2");
    }
}
