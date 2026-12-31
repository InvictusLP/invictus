//! Drive a single chain with the same bounded lease and crash policy as the
//! deterministic reducer. A separate connection renews during a slow flush.
use super::*;
use crate::runtime::{Limits, Phase, Supervisor};
use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::time::{sleep, timeout};

pub struct Service<'a> {
    pub lease: Lease<'a>,
    pub settings: &'a Settings,
    pub runtime: &'a Limits,
    pub coalesce_ms: NonZeroU64,
}
pub struct Databases<'a> {
    pub work: &'a mut PgConnection,
    pub lease: &'a sqlx::PgPool,
    pub executor: &'a tokio::runtime::Handle,
}
pub enum Status<'a> {
    Standby,
    Audit(String),
    Saturated(i64),
    Started,
    Processed(&'a Step, &'a AuditResult),
    /// The log range the nodes hold the live and the audit reads to.
    Limited([Option<u64>; 2]),
    Crash(&'a Error, u32),
    Halted(&'a Error),
}
/// Renewal runs on the process executor, even while an engine thread waits
/// synchronously for a range. Dropping the guard cancels the renewal task.
pub(crate) struct Renewal(tokio::task::JoinHandle<Result<()>>);
impl Drop for Renewal {
    fn drop(&mut self) {
        self.0.abort();
    }
}
impl Renewal {
    pub(crate) async fn lost(&mut self) -> Result<()> {
        (&mut self.0)
            .await
            .map_err(|_| Error::Invalid("renewal stopped"))?
    }
    pub(crate) fn start(
        executor: &tokio::runtime::Handle,
        pool: &sqlx::PgPool,
        lease: &Lease<'_>,
        runtime: Limits,
        confirmed: Arc<AtomicU64>,
        now: impl Fn() -> u64 + Send + 'static,
    ) -> Self {
        let pool = pool.clone();
        let (scope, holder) = (lease.scope.to_owned(), lease.holder.to_owned());
        Self(executor.spawn(async move {
            let lease = Lease {
                scope: &scope,
                holder: &holder,
            };
            let result = renew(&pool, lease, runtime, &confirmed, now).await;
            confirmed.store(u64::MAX, Ordering::Release);
            result
        }))
    }
}
async fn renew(
    pool: &sqlx::PgPool,
    lease: Lease<'_>,
    runtime: Limits,
    confirmed: &AtomicU64,
    now: impl Fn() -> u64,
) -> Result<()> {
    let ttl = NonZeroU32::new(runtime.lease_ttl_ms).ok_or("invalid lease TTL")?;
    let mut wait = runtime.lease_renew_ms;
    let stop = u64::from(runtime.lease_stop_ms);
    loop {
        let last = confirmed.load(Ordering::Acquire);
        let elapsed = now().checked_sub(last).ok_or("clock moved backwards")?;
        sleep(Duration::from_millis(
            u64::from(wait).min(stop.saturating_sub(elapsed)),
        ))
        .await;
        let asked = now();
        let remaining =
            stop.saturating_sub(asked.checked_sub(last).ok_or("clock moved backwards")?);
        if remaining == 0 {
            return Err("lease expired".into());
        }
        let result = timeout(Duration::from_millis(remaining), async {
            let mut db = pool.acquire().await?;
            lease.renew(&mut db, ttl).await
        })
        .await;
        if now().saturating_sub(last) >= stop {
            return Err("lease expired".into());
        }
        match result {
            Ok(Ok(true)) => {
                confirmed.store(asked, Ordering::Release);
                wait = runtime.lease_renew_ms;
            }
            Ok(Ok(false)) | Err(_) => return Err("lease lost".into()),
            Ok(Err(_)) => wait = runtime.lease_renew_ms / 2,
        }
    }
}
impl Service<'_> {
    /// The stop future may be a signal or a virtual-clock deadline. A shutdown
    /// drains only the in-flight batch, bounded by the configured drain timeout.
    pub async fn run<E: Endpoint, A: Endpoint, P: crate::publish::Port>(
        &self,
        db: Databases<'_>,
        io: Cycle<'_, E, A, P>,
        now: impl Fn() -> u64 + Clone + Send + 'static,
        random: impl Fn() -> f64,
        stop: impl Future<Output = ()>,
        mut report: impl FnMut(Status<'_>),
    ) -> Result<Phase> {
        self.runtime.validate()?;
        if self.runtime.lease_stop_ms != self.settings.stop_ms.get()
            || self.runtime.lease_ttl_ms != self.settings.ttl_ms.get()
        {
            return Err("inconsistent lease settings".into());
        }
        tokio::pin!(stop);
        let mut supervisor = Supervisor::default();
        let mut limits = [None; 2];
        let standby = Duration::from_millis(u64::from(self.runtime.lease_renew_ms));
        loop {
            let start = now();
            let acquired = tokio::select! {
                biased;
                ()=&mut stop=>{
                    self.lease.release(db.work).await?;
                    return Ok(Phase::Draining)
                },
                result=timeout(Duration::from_millis(self.runtime.lease_stop_ms.into()),
                    Runner::start_with_limit(db.work,io.live,&self.lease,self.settings,io.policy.max_spans,&now))=>
                    result.unwrap_or(Err(Error::Invalid("lease acquisition stalled"))),
            };
            let error = match acquired {
                Ok(None) => {
                    report(Status::Standby);
                    tokio::select! {()=&mut stop=>return Ok(Phase::Draining),()=sleep(standby)=>continue}
                }
                Err(error) => error,
                Ok(Some(mut runner)) => {
                    report(Status::Started);
                    let mut task = Renewal::start(
                        db.executor,
                        db.lease,
                        &self.lease,
                        *self.runtime,
                        runner.confirmed.clone(),
                        now.clone(),
                    );
                    let renew = task.lost();
                    tokio::pin!(renew);
                    let mut shutdown = false;
                    let result = 'cycles: loop {
                        let tick = tokio::time::Instant::now();
                        let outcome = {
                            let cycle = runner.cycle(
                                db.work,
                                self.settings,
                                Cycle {
                                    live: io.live,
                                    audit: io.audit,
                                    policy: io.policy,
                                    publish: io.publish,
                                    port: io.port,
                                },
                                &now,
                            );
                            tokio::pin!(cycle);
                            tokio::select! {
                                biased;
                                lost=&mut renew=>break lost,
                                ()=&mut stop=>{
                                    let draining=tokio::select!{
                                        biased;
                                        lost=&mut renew=>lost,
                                        done=timeout(Duration::from_millis(self.runtime.drain_timeout_ms),&mut cycle)=>
                                            done.map_err(|_|Error::Invalid("drain timed out")).and_then(|r|r.map(|_|())),
                                    };
                                    shutdown=true;
                                    break draining;
                                }
                                step=&mut cycle=>step,
                            }
                        };
                        let now_limits = [io.live.limit(), io.audit.limit()];
                        if now_limits != limits {
                            limits = now_limits;
                            report(Status::Limited(limits));
                        }
                        let (step, audit) = match outcome {
                            Ok(pair) => pair,
                            Err(error) => break Err(error),
                        };
                        report(Status::Processed(&step, &audit));
                        if runner.audit.saturated && !runner.audit.announced {
                            report(Status::Saturated(runner.marker));
                        }
                        runner.audit.announced = runner.audit.saturated;
                        match runner.summary(db.work, now()).await {
                            Ok(Some(summary)) => report(Status::Audit(summary)),
                            Ok(None) => (),
                            Err(e) => break Err(e),
                        }
                        if matches!(step, Step::Idle)
                            || matches!(runner.state.phase, Phase::Live | Phase::Polled)
                        {
                            let empty = matches!(step, Step::Idle)
                                || matches!(&step,Step::Committed{batch,..} if batch.touched.is_empty() && batch.registered.is_empty());
                            loop {
                                let ms = io.port.wait_ms(
                                    self.coalesce_ms.get(),
                                    empty,
                                    now(),
                                    tick.elapsed().as_millis() as u64,
                                );
                                if ms == 0 {
                                    break;
                                }
                                tokio::select! {
                                    lost=&mut renew=>break 'cycles lost,
                                    ()=&mut stop=>break 'cycles Ok(()),
                                    ()=sleep(Duration::from_millis(ms))=>()
                                }
                            }
                        }
                    };
                    if shutdown {
                        let released = self.lease.release(db.work).await;
                        result?;
                        released?;
                        return Ok(Phase::Draining);
                    }
                    match result {
                        Ok(()) => {
                            self.lease.release(db.work).await?;
                            return Ok(Phase::Draining);
                        }
                        Err(error) => error,
                    }
                }
            };
            // A failed release leaves the lease to expire and must not mask the failure.
            let _release = self.lease.release(db.work).await;
            // The process owns the pool. Return a broken connection for
            // replacement instead of restarting against the same dead socket.
            if matches!(
                error,
                Error::Database(sqlx::Error::Io(_) | sqlx::Error::Protocol(_))
            ) {
                return Err(error);
            }
            let Some(delay) = supervisor.crash(self.runtime, start, now(), &random)? else {
                report(Status::Halted(&error));
                return Ok(Phase::Halted {
                    reason: Halt::CrashLoop,
                });
            };
            report(Status::Crash(&error, delay));
            io.live.reset();
            io.audit.reset();
            tokio::select! {()=&mut stop=>return Ok(Phase::Draining),()=sleep(Duration::from_millis(u64::from(delay)))=>()}
        }
    }
}
