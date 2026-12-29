use super::*;
use futures_util::StreamExt;
use redis::aio::MultiplexedConnection;
use std::{
    net::IpAddr,
    sync::{Mutex, Weak, atomic::AtomicU64},
};

#[derive(Default)]
struct Counts {
    total: usize,
    addresses: HashMap<IpAddr, usize>,
    accounts: HashMap<String, usize>,
}
pub(super) struct Permit {
    hub: Arc<Hub>,
    ip: IpAddr,
    account: Option<String>,
}
impl Drop for Permit {
    fn drop(&mut self) {
        let Ok(mut counts) = self.hub.counts.lock() else {
            return;
        };
        counts.total -= 1;
        if let Some(n) = counts.addresses.get_mut(&self.ip) {
            *n -= 1;
            if *n == 0 {
                counts.addresses.remove(&self.ip);
            }
        }
        if let Some(id) = &self.account
            && let Some(n) = counts.accounts.get_mut(id)
        {
            *n -= 1;
            if *n == 0 {
                counts.accounts.remove(id);
            }
        }
    }
}
type Feeds = HashMap<i64, HashMap<&'static str, Weak<Feed>>>;
type View = (u64, Instant, Arc<Value>);
#[derive(Default)]
pub(crate) struct Hub {
    counts: Mutex<Counts>,
    feeds: Mutex<Feeds>,
    commands: Mutex<Option<MultiplexedConnection>>,
    env: String,
    pub(super) draining: Arc<AtomicBool>,
    pub(super) ready: AtomicBool,
}
pub(super) struct Feed {
    pub id: i64,
    pub slug: &'static str,
    pub interval: &'static str,
    pub length: i64,
    generation: AtomicU64,
    held_until: AtomicU64,
    cached: tokio::sync::Mutex<Option<View>>,
}
impl Feed {
    pub fn expired(&self, ttl: Duration) -> bool {
        self.cached
            .try_lock()
            .is_ok_and(|c| c.as_ref().is_none_or(|(_, at, _)| at.elapsed() >= ttl))
    }
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
    pub async fn view(
        &self,
        state: &State,
        revision: u64,
        ttl: Duration,
    ) -> Result<Arc<Value>, ()> {
        let mut cached = self.cached.lock().await;
        if let Some((seen, at, value)) = &*cached
            && *seen >= revision
            && at.elapsed() < ttl
        {
            return Ok(value.clone());
        }
        let value = Arc::new(snapshot::read(state, self).await.map_err(|_| ())?);
        let changed = cached
            .as_ref()
            .is_some_and(|(old, _, v)| *old == revision && *v != value);
        let version = if changed
            && self
                .generation
                .compare_exchange(revision, revision + 1, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
        {
            revision + 1
        } else {
            revision
        };
        *cached = Some((version, Instant::now(), value.clone()));
        Ok(value)
    }
}
impl Hub {
    pub fn start(
        url: Option<String>,
        env: Option<String>,
        settings: Arc<Settings>,
        draining: Arc<AtomicBool>,
    ) -> Arc<Self> {
        let Some((client, env)) = url
            .and_then(|u| redis::Client::open(u).ok())
            .zip(env.filter(|s| matches!(s.as_str(), "local" | "staging" | "production")))
        else {
            eprintln!("live Redis unavailable, WebSocket upgrades disabled");
            return Arc::default();
        };
        let hub = Arc::new(Self {
            env,
            draining,
            ..Default::default()
        });
        let owner = hub.clone();
        tokio::spawn(async move {
            while !owner.draining.load(Ordering::Acquire) {
                owner.listen(&client).await;
                owner.ready.store(false, Ordering::Release);
                if let Ok(mut commands) = owner.commands.lock() {
                    *commands = None;
                }
                eprintln!("live Redis subscription interrupted");
                tokio::time::sleep(Duration::from_millis(settings.now().live.ping_interval_ms))
                    .await;
            }
        });
        hub
    }
    async fn listen(&self, client: &redis::Client) {
        let prefix = format!("{}:t:pool/", self.env);
        let connect = async {
            let mut sub = client.get_async_pubsub().await?;
            sub.psubscribe(format!("{prefix}*")).await?;
            let con = client.get_multiplexed_async_connection().await?;
            Ok::<_, redis::RedisError>((sub, con))
        };
        let Ok(Ok((mut sub, con))) = timeout(REQUEST_LIMIT, connect).await else {
            return;
        };
        if let Ok(mut commands) = self.commands.lock() {
            *commands = Some(con);
        } else {
            return;
        }
        if let Ok(feeds) = self.feeds.lock() {
            for feed in feeds
                .values()
                .flat_map(|m| m.values())
                .filter_map(Weak::upgrade)
            {
                feed.generation.fetch_add(1, Ordering::Release);
            }
        }
        self.ready.store(true, Ordering::Release);
        let mut messages = sub.on_message();
        while let Some(msg) = messages.next().await {
            if self.draining.load(Ordering::Acquire) {
                return;
            }
            if let Some(id) = msg
                .get_channel_name()
                .strip_prefix(&prefix)
                .and_then(|s| s.parse::<i64>().ok())
            {
                self.invalidate(id);
            }
        }
    }
    pub(super) fn invalidate(&self, id: i64) {
        if let Ok(feeds) = self.feeds.lock()
            && let Some(group) = feeds.get(&id)
        {
            for f in group.values().filter_map(Weak::upgrade) {
                f.generation.fetch_add(1, Ordering::Release);
            }
        }
    }
    pub(super) fn reserve(
        self: &Arc<Self>,
        ip: IpAddr,
        account: Option<String>,
        limits: &Limits,
    ) -> Option<Permit> {
        let mut c = self.counts.lock().ok()?;
        let limit = limits.max_sockets_per_caller;
        if c.total >= limits.max_sockets
            || c.addresses.get(&ip).is_some_and(|n| *n >= limit)
            || account
                .as_ref()
                .and_then(|a| c.accounts.get(a))
                .is_some_and(|n| *n >= limit)
        {
            return None;
        }
        c.total += 1;
        *c.addresses.entry(ip).or_default() += 1;
        if let Some(id) = &account {
            *c.accounts.entry(id.clone()).or_default() += 1;
        }
        Some(Permit {
            hub: self.clone(),
            ip,
            account,
        })
    }
    pub(super) fn feed(
        &self,
        id: i64,
        slug: &'static str,
        interval: &'static str,
        length: i64,
    ) -> Result<Arc<Feed>, ()> {
        let mut feeds = self.feeds.lock().map_err(|_| ())?;
        if let Some(f) = feeds
            .get(&id)
            .and_then(|m| m.get(interval))
            .and_then(Weak::upgrade)
        {
            return Ok(f);
        }
        feeds.retain(|_, m| {
            m.retain(|_, f| f.strong_count() > 0);
            !m.is_empty()
        });
        let f = Arc::new(Feed {
            id,
            slug,
            interval,
            length,
            generation: AtomicU64::new(1),
            held_until: AtomicU64::new(0),
            cached: Default::default(),
        });
        feeds
            .entry(id)
            .or_default()
            .insert(interval, Arc::downgrade(&f));
        Ok(f)
    }
    pub(super) async fn hold(&self, f: &Feed, attention: &Attention) -> Result<(), ()> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| ())?
            .as_millis() as u64;
        let old = f.held_until.load(Ordering::Acquire);
        if now < old
            || f.held_until
                .compare_exchange(
                    old,
                    now + attention.heartbeat_ms,
                    Ordering::AcqRel,
                    Ordering::Acquire,
                )
                .is_err()
        {
            return Ok(());
        }
        let mut con = self.commands.lock().map_err(|_| ())?.clone().ok_or(())?;
        let key = format!("{}:att:hot:{}", self.env, chain_id(f.slug).ok_or(())?);
        let updated = redis::cmd("ZADD")
            .arg(key)
            .arg("GT")
            .arg(now + attention.hold_ms)
            .arg(f.id)
            .query_async::<u64>(&mut con)
            .await;
        if updated.is_err() {
            f.held_until.store(0, Ordering::Release);
            return Err(());
        }
        Ok(())
    }
}
