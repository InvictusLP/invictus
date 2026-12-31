use super::*;
use crate::{
    evm::{Source, plan},
    rpc::{Operator, Rpc},
    runner::{self, Databases, Renewal, Status},
    runtime::{Phase, Supervisor},
    solana::stream,
    store::{Error, Lease},
};
use settings::Settings;
use std::sync::atomic::AtomicU64;
type Result<T> = std::result::Result<T, Error>;
/// Fixed text only. A database error may quote its connection.
pub(super) fn reason(e: &Error) -> &'static str {
    match e {
        Error::Invalid(reason) => reason,
        _ => "database failed",
    }
}
#[derive(Clone)]
pub(super) struct Worker {
    pub bucket: Option<budget::Shared>,
    pub client: Option<redis::Client>,
    pub route: env::Route,
    pub chain: i16,
    pub ready: Arc<AtomicBool>,
    pub work: PgPool,
    pub renewals: PgPool,
    pub holder: String,
    pub name: String,
    pub clock: Clock,
    pub cache: Option<Shared>,
    pub executor: Handle,
    pub settings: watch::Receiver<Arc<Settings>>,
    pub stop: Arc<AtomicBool>,
}
impl Worker {
    pub fn rpc(
        &self,
        operators: &[Operator],
        backfill: bool,
        width: usize,
        secondary: usize,
    ) -> Rpc {
        Rpc::guarded(
            operators.to_vec(),
            backfill,
            width,
            secondary,
            self.executor.clone(),
            self.clock.now.clone(),
        )
    }
    fn started(&self, value: bool) {
        self.ready.store(value, Ordering::Release)
    }
    fn changed(&self) -> impl std::future::Future<Output = ()> + use<> {
        let mut rx = self.settings.clone();
        let stop = self.stop.clone();
        async move {
            tokio::select! {_ = rx.changed()=>(),()=stopping(&stop)=>()}
        }
    }
    pub async fn run(mut self) -> Result<()> {
        let scope = self.route.chain.slug.to_ascii_lowercase();
        let lease = Lease {
            scope: &scope,
            holder: &self.holder,
        };
        let mut supervisor = Supervisor::default();
        while !self.stop.load(Ordering::Acquire) {
            let settings = self.settings.borrow_and_update().clone();
            let start = (self.clock.now)();
            let result = if let Some(evm) = &self.route.chain.evm {
                self.evm(evm, &settings, &scope).await
            } else {
                self.solana(&lease, &settings).await
            };
            self.started(false);
            if self.stop.load(Ordering::Acquire) {
                return result;
            }
            if result.is_ok() {
                continue;
            }
            let _released = async {
                let mut db = self.work.acquire().await?;
                lease.release(&mut db).await
            }
            .await;
            let Some(wait) =
                supervisor.crash(&settings.runtime, start, (self.clock.now)(), || {
                    (self.clock.draw)()
                })?
            else {
                return Err("crash loop".into());
            };
            eprintln!("{scope} restarting in {wait} ms");
            tokio::select! {()=self.changed()=>(),()=sleep(Duration::from_millis(wait.into()))=>()}
        }
        Ok(())
    }
    async fn evm(&self, evm: &env::Evm, s: &Settings, scope: &str) -> Result<()> {
        let p = s.cadence(&self.route.chain.id);
        let bucket = self.bucket.as_ref().ok_or("missing chain budget")?;
        bucket
            .lock()
            .map_err(|_| "bucket unavailable")?
            .configure(p);
        let metered =
            |rpc: Rpc| rpc.metered(self.executor.clone(), p, bucket.clone(), self.stop.clone());
        let max = p.max_range.unwrap_or(evm.max);
        eprintln!("{scope} reads logs of up to {max} blocks at a time");
        let plan = plan(&self.route.chain.id).map_err(|_| "unknown deployment")?;
        let mut live = Source::new(
            vec![metered(self.rpc(
                &self.route.live,
                false,
                s.follow.header_concurrency,
                s.follow.reread_concurrency,
            ))],
            plan.live,
            max.get(),
            s.engine.ring_size,
        )
        .map_err(|_| "invalid live source")?
        .sparse();
        let mut audit = Source::new(
            vec![metered(self.rpc(
                &self.route.audit,
                true,
                s.audit.header_concurrency,
                s.audit.receipt_concurrency,
            ))],
            plan.audit,
            s.policy(evm).span.get(),
            4000.try_into().map_err(|_| "invalid audit ring")?,
        )
        .map_err(|_| "invalid audit source")?
        .sparse();
        let mut settings = s.runner(self.chain, evm)?;
        settings.max_span = max;
        let mut cache = Cache(self.cache.clone(), s.engine.pipeline_batch.get(), None);
        cache.2 = Some(attention::Watch::new(
            self.client.clone(),
            format!("{}:att:hot:{}", self.name, self.route.chain.id),
            p,
            bucket.clone(),
        ));
        let mut work = self.work.acquire().await?;
        let databases = Databases {
            work: &mut work,
            lease: &self.renewals,
            executor: &self.executor,
        };
        let service = runner::Service {
            lease: Lease {
                holder: &self.holder,
                scope,
            },
            settings: &settings,
            runtime: &s.runtime,
            coalesce_ms: evm.ms,
        };
        let io = runner::Cycle {
            live: &mut live,
            audit: &mut audit,
            policy: &s.policy(evm),
            publish: &s.publish(&self.name),
            port: &mut cache,
        };
        let now = self.clock.now.clone();
        let phase = service
            .run(
                databases,
                io,
                move || now(),
                || (self.clock.draw)(),
                self.changed(),
                |status| match status {
                    Status::Started | Status::Standby => self.started(true),
                    Status::Crash(e, delay) => {
                        self.started(false);
                        eprintln!("{scope} restarting in {delay} ms, {}", reason(e))
                    }
                    Status::Halted(e) => {
                        self.started(false);
                        eprintln!("{scope} crash loop, {}", reason(e))
                    }
                    Status::Limited(limits) => {
                        for (name, limit) in ["live", "audit"].iter().zip(limits) {
                            if let Some(n) = limit {
                                eprintln!(
                                    "{scope} {name} log range limited to {n} blocks by the node"
                                )
                            }
                        }
                    }
                    Status::Audit(summary) => eprintln!("{scope} audit {summary}"),
                    Status::Saturated(height) => {
                        eprintln!("{scope} audit saturated, unproven from {height}")
                    }
                    Status::Processed(_, runner::AuditResult::Retry(r)) if r.mode != "capacity" => {
                        eprintln!("{scope} audit deferred")
                    }
                    _ => (),
                },
            )
            .await?;
        if matches!(phase, Phase::Halted { .. }) {
            self.started(false);
            eprintln!("{scope} halted");
            stopping(&self.stop).await;
        }
        Ok(())
    }
    async fn solana(&self, lease: &Lease<'_>, s: &Settings) -> Result<()> {
        let mut db = self.work.acquire().await?;
        let ttl = s
            .runtime
            .lease_ttl_ms
            .try_into()
            .map_err(|_| "invalid lease TTL")?;
        let confirmed = loop {
            let start = (self.clock.now)();
            let acquired = timeout(
                Duration::from_millis(s.runtime.lease_stop_ms.into()),
                lease.acquire(&mut db, ttl),
            )
            .await
            .map_err(|_| "lease stalled")??;
            self.started(true);
            if acquired {
                break Arc::new(AtomicU64::new(start));
            }
            tokio::select! {
                ()=self.changed()=>return Ok(()),
                ()=sleep(Duration::from_millis(s.runtime.lease_renew_ms.into()))=>()
            }
        };
        let now = self.clock.now.clone();
        let mut task = Renewal::start(
            &self.executor,
            &self.renewals,
            lease,
            s.runtime,
            confirmed.clone(),
            move || now(),
        );
        let owned = || {
            (self.clock.now)()
                .checked_sub(confirmed.load(Ordering::Acquire))
                .is_some_and(|age| age < u64::from(s.runtime.lease_stop_ms))
        };
        let mut rpc = self.rpc(&self.route.live, false, s.solana.swap_concurrency, 1);
        let window = stream::Window {
            slots: s
                .solana
                .window_slots
                .get()
                .try_into()
                .map_err(|_| "invalid slot window")?,
            rows: s.solana.window_rows.get(),
            timeout: Duration::from_millis(s.solana.finality_timeout_ms.get()),
            refresh: Duration::from_millis(s.engine.directory_refresh_ms.get()),
            poll: Duration::from_millis(s.solana.poll_ms),
        };
        let now = || (self.clock.now)();
        let outcome = tokio::select! {
            lost=task.lost()=>lost,
            ()=self.changed()=>Ok(()),
            result=stream::run(&mut db,&mut rpc,self.chain,s.solana.limits(),window,stream::Clock{now:&now,owned:&owned})=>result,
        };
        drop(task);
        lease.release(&mut db).await?;
        outcome
    }
}
