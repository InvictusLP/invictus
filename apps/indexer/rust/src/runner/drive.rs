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
    pub lease: &'a mut PgConnection,
}
pub enum Status<'a> {
    Processed(&'a Step, &'a AuditResult),
    Crash(&'a Error, u32),
    Halted(&'a Error),
}
impl Service<'_> {
    async fn renew(
        &self,
        db: &mut PgConnection,
        confirmed: Arc<AtomicU64>,
        now: impl Fn() -> u64,
    ) -> Result<()> {
        let mut wait = self.runtime.lease_renew_ms;
        let stop = u64::from(self.runtime.lease_stop_ms);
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
            let result = timeout(
                Duration::from_millis(remaining),
                self.lease.renew(db, self.settings.ttl_ms),
            )
            .await;
            if now().saturating_sub(last) >= stop {
                return Err("lease expired".into());
            }
            match result {
                Ok(Ok(true)) => {
                    confirmed.store(asked, Ordering::Release);
                    wait = self.runtime.lease_renew_ms;
                }
                Ok(Ok(false)) | Err(_) => return Err("lease lost".into()),
                Ok(Err(_)) => wait = self.runtime.lease_renew_ms / 2,
            }
        }
    }
    /// The stop future may be a signal or a virtual-clock deadline. A shutdown
    /// drains only the in-flight batch, bounded by the configured drain timeout.
    pub async fn run<E: Endpoint, A: Endpoint, P: crate::publish::Port>(
        &self,
        db: Databases<'_>,
        io: Cycle<'_, E, A, P>,
        now: impl Fn() -> u64,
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
        let standby = Duration::from_millis(u64::from(self.runtime.lease_renew_ms));
        loop {
            let start = now();
            let acquired = tokio::select! {
                biased;
                ()=&mut stop=>{
                    self.lease.release(db.work).await?;
                    return Ok(Phase::Draining)
                },
                result=Runner::start(db.work,io.live,&self.lease,self.settings,&now)=>result,
            };
            let error = match acquired {
                Ok(None) => {
                    tokio::select! {()=&mut stop=>return Ok(Phase::Draining),()=sleep(standby)=>continue}
                }
                Err(error) => error,
                Ok(Some(mut runner)) => {
                    let renew = self.renew(db.lease, runner.confirmed.clone(), &now);
                    tokio::pin!(renew);
                    let mut shutdown = false;
                    let result = loop {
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
                        let (step, audit) = match outcome {
                            Ok(pair) => pair,
                            Err(error) => break Err(error),
                        };
                        report(Status::Processed(&step, &audit));
                        if matches!(step, Step::Idle)
                            || matches!(runner.state.phase, Phase::Live | Phase::Polled)
                        {
                            tokio::select! {
                                lost=&mut renew=>break lost,
                                ()=&mut stop=>break Ok(()),
                                ()=sleep(Duration::from_millis(self.coalesce_ms.get()))=>()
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
