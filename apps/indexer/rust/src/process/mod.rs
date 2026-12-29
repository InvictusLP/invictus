//! The process runtime owns socket drivers, settings, probes and renewals.
//! Each configured chain has one bounded, independently supervised thread.
mod attention;
mod env;
mod holdings;
mod probes;
mod seed;
mod settings;
pub use seed::seed;
mod worker;
use crate::evm::budget;

use crate::{
    publish::{Command, Port},
    redis::Redis,
};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{
    collections::BTreeSet,
    io::{Read, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    runtime::Handle,
    sync::watch,
    time::{sleep, timeout},
};

pub trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}
pub type Connected = Box<dyn Stream>;
#[derive(Clone)]
pub struct Clock {
    pub now: Arc<dyn Fn() -> u64 + Send + Sync>,
    pub draw: Arc<dyn Fn() -> f64 + Send + Sync>,
}
type Shared = Arc<Mutex<Redis<Connected>>>;
struct Cache(Option<Shared>, usize, Option<attention::Watch>);
impl Port for Cache {
    fn wait_ms(&mut self, base: u64, empty: bool, now: u64, elapsed: u64) -> u64 {
        self.2.as_mut().map_or(base.saturating_sub(elapsed), |w| {
            w.wait_ms(empty, now, elapsed)
        })
    }
    fn enabled(&self) -> bool {
        self.0.is_some() || self.2.as_ref().is_some_and(|w| w.connected())
    }
    fn pipeline(&mut self, calls: &[Command]) -> Result<Vec<Option<String>>, &'static str> {
        if self.0.is_none()
            && let Some(w) = &mut self.2
        {
            return w.pipeline(calls, self.1);
        }
        let mut redis = self
            .0
            .as_ref()
            .ok_or("no cache")?
            .lock()
            .map_err(|_| "cache unavailable")?;
        let mut answers = vec![];
        for batch in calls.chunks(self.1) {
            answers.extend(redis.pipeline(batch)?)
        }
        Ok(answers)
    }
}
async fn stopping(stop: &AtomicBool) {
    while !stop.load(Ordering::Acquire) {
        sleep(Duration::from_millis(25)).await
    }
}

/// The injected stream must already be authenticated and have bounded read
/// and write deadlines. A detached process leaves publication debt in SQL.
pub async fn run(
    get: impl Fn(&str) -> Option<String>,
    redis: Option<Connected>,
    clock: Clock,
    stop: Arc<AtomicBool>,
) -> Result<(), &'static str> {
    let env = env::Env::load(&get)?;
    let client = get("CACHE_REDIS_URL").and_then(|url| redis::Client::open(url).ok());
    if redis.is_none() && client.is_none() {
        eprintln!("Redis stream absent, live publication and reconciliation disabled")
    }
    let work = PgPoolOptions::new()
        .max_connections(12)
        .connect_lazy_with(env.db.clone());
    let renewals = PgPoolOptions::new()
        .max_connections(env.routes.len() as u32 + 1)
        .connect_lazy_with(env.db);
    let started = env
        .routes
        .iter()
        .map(|_| Arc::new(AtomicBool::new(false)))
        .collect::<Vec<_>>();
    let listener = tokio::net::TcpListener::bind(env.address)
        .await
        .map_err(|_| "health listener unavailable")?;
    let cache = redis.map(|s| Arc::new(Mutex::new(Redis::new(s))));
    let budgets: Vec<_> = env
        .routes
        .iter()
        .map(|r| {
            r.chain
                .evm
                .as_ref()
                .map(|_| budget::Bucket::new(r.chain.id.clone(), Default::default()))
        })
        .collect();
    let probes = tokio::spawn(
        probes::Health {
            budgets: budgets.iter().flatten().cloned().collect(),
            work: work.clone(),
            renewals: renewals.clone(),
            timeout: env.timeout,
            draining: stop.clone(),
            started: started.clone(),
            cache: Cache(cache.clone(), 1, None),
        }
        .serve(listener),
    );
    let result = async {
        let mut reported = BTreeSet::new();
        let initial = settings::load(&work, &mut reported).await?;
        let mut values = initial.values;
        let (tx, rx) = watch::channel(Arc::new(initial.settings));
        let holder: String =
            sqlx::query_scalar("SELECT gen_random_uuid()::text WHERE current_user='indexer'")
                .fetch_one(&work)
                .await
                .map_err(|_| "indexer database role required")?;
        let mut workers = vec![];
        for ((route, ready), bucket) in env.routes.into_iter().zip(started).zip(budgets) {
            let chain: i16 = sqlx::query_scalar(
                "SELECT chain_no FROM network.chains WHERE caip2=$1 AND vm::text=$2",
            )
            .bind(&route.chain.id)
            .bind(if route.chain.evm.is_some() {
                "evm"
            } else {
                "svm"
            })
            .fetch_one(&work)
            .await
            .map_err(|_| "chain missing from network.chains")?;
            if let Some(evm) = &route.chain.evm
                && evm.max.get() > rx.borrow().engine.ring_size.get() as u64
            {
                return Err("header ring too small");
            }
            workers.push(worker::Worker {
                bucket,
                client: client.clone(),
                route,
                chain,
                ready,
                work: work.clone(),
                renewals: renewals.clone(),
                holder: holder.clone(),
                name: env.name.clone(),
                clock: clock.clone(),
                cache: cache.clone(),
                executor: Handle::current(),
                settings: rx.clone(),
                stop: stop.clone(),
            });
        }
        let expected = workers.len()
            + workers
                .iter()
                .filter(|w| w.route.chain.evm.is_some())
                .count();
        let mut threads = vec![];
        for worker in workers {
            if worker.route.chain.evm.is_some() {
                let reader = worker.clone();
                let id = format!("{}:positions", reader.route.chain.id);
                match std::thread::Builder::new().name(id.clone()).spawn(move || {
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        reader.executor.clone().block_on(reader.holdings())
                    }));
                    if !matches!(result, Ok(Ok(()))) {
                        eprintln!("{id} halted");
                    }
                }) {
                    Ok(handle) => threads.push(handle),
                    Err(_) => {
                        stop.store(true, Ordering::Release);
                        break;
                    }
                }
            }
            let executor = worker.executor.clone();
            let ready = worker.ready.clone();
            let id = worker.route.chain.id.clone();
            let thread = std::thread::Builder::new().name(id.clone()).spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    executor.block_on(worker.run())
                }));
                ready.store(false, Ordering::Release);
                if !matches!(result, Ok(Ok(()))) {
                    eprintln!("{id} halted");
                }
            });
            match thread {
                Ok(handle) => threads.push(handle),
                Err(_) => {
                    stop.store(true, Ordering::Release);
                    break;
                }
            }
        }
        tokio::select! {
            ()=stopping(&stop)=>(),
            ()=async{
                loop{
                    sleep(Duration::from_secs(30)).await;
                    match settings::load(&work,&mut reported).await{
                        Ok(next) if next.values!=values=>{
                            values=next.values;
                            tx.send_replace(Arc::new(next.settings));
                        }
                        Ok(_)=>(),
                        Err(_)=>eprintln!("settings read failed, retaining previous values"),
                    }
                }
            }=>()
        }
        let duration = Duration::from_millis(rx.borrow().runtime.drain_timeout_ms);
        let complete = threads.len() == expected;
        timeout(duration, async {
            while threads.iter().any(|h| !h.is_finished()) {
                sleep(Duration::from_millis(10)).await
            }
            for thread in threads {
                thread.join().map_err(|_| "chain thread failed")?;
            }
            work.close().await;
            renewals.close().await;
            if complete {
                Ok(())
            } else {
                Err("cannot start chain thread")
            }
        })
        .await
        .map_err(|_| "drain timed out")?
    }
    .await;
    probes.abort();
    result
}
