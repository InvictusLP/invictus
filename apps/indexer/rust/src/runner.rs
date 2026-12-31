//! One chain under a confirmed lease. A failure ends the run. Restart
//! reconstructs the directory, canonical hashes and pending audit range from SQL.
use crate::{
    adapters::{decode, ramses_pairs},
    audit::{Queue, Range},
    batch::{Batch, Position, transform},
    evm::{Endpoint, Failure, Read, Source},
    fork::{Block, Committed},
    runtime::{Halt, Signal, State},
    store::{self, Cursor, Error, Lease, Loaded},
};
use alloy_primitives::Address;
use sqlx::{Connection, PgConnection, Row};
use std::{
    collections::{BTreeMap, HashMap},
    num::{NonZeroU32, NonZeroU64, NonZeroUsize},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};
type Result<T> = std::result::Result<T, Error>;
pub struct Runner {
    pub state: State,
    pub cursor: Cursor,
    pub queue: Queue,
    committed: Committed,
    bound: NonZeroU64,
    max_span: u64,
    loaded: Loaded,
    confirmed: Arc<AtomicU64>,
    marker: i64,
    audit: check::Ledger,
    stop_ms: NonZeroU32,
    verification: crate::evm::Limits,
    directory_at: u64,
    owing: Vec<i64>,
    reconciled: bool,
}
pub enum Step {
    Idle,
    RolledBack(Vec<i64>),
    Committed { batch: Batch, quarantined: usize },
}
mod check;
mod drive;
pub use check::{AuditPolicy, AuditResult};
pub(crate) use drive::Renewal;
pub use drive::{Databases, Service, Status};
/// Inputs for one leased follow cycle. Live and audit read different operators.
pub struct Cycle<'a, E, A, P> {
    pub live: &'a mut Source<E>,
    pub audit: &'a mut Source<A>,
    pub policy: &'a AuditPolicy,
    pub publish: &'a crate::publish::Settings<'a>,
    pub port: &'a mut P,
}
pub struct Settings {
    pub refresh_ms: NonZeroU64,
    pub verification: crate::evm::Limits,
    pub chain: i16,
    pub bound: NonZeroU64,
    pub max_span: NonZeroU64,
    pub capacity: NonZeroUsize,
    pub ttl_ms: NonZeroU32,
    pub stop_ms: NonZeroU32,
    pub margin: u64,
    pub span_step: u64,
}
impl Runner {
    async fn reconcile(
        &mut self,
        db: &mut PgConnection,
        settings: &crate::publish::Settings<'_>,
        port: &mut impl crate::publish::Port,
    ) -> Result<()> {
        match store::reconcile(db, self.cursor, self.bound.get(), settings, port).await {
            Ok(_) => self.reconciled = true,
            Err(Error::Invalid("Redis disconnected")) => self.reconciled = false,
            Err(e) => return Err(e),
        }
        Ok(())
    }
    /// Reconcile a restarted writer first, then publish only committed rows.
    /// A failure ends this run. Unpublished data stays in SQL for restart.
    pub async fn cycle<E: Endpoint, A: Endpoint, P: crate::publish::Port>(
        &mut self,
        db: &mut PgConnection,
        settings: &Settings,
        io: Cycle<'_, E, A, P>,
        now: impl Fn() -> u64,
    ) -> Result<(Step, AuditResult)> {
        self.check(now(), self.stop_ms)?;
        if !io.port.enabled() {
            self.reconciled = false;
        } else if !self.reconciled {
            self.reconcile(db, io.publish, io.port).await?;
        }
        let step = self.step(db, io.live, settings, &now).await?;
        self.check(now(), self.stop_ms)?;
        match &step {
            Step::Committed { batch, .. } if io.port.enabled() => {
                match store::publish_batch(db, self.directory(), batch, io.publish, io.port).await {
                    Err(Error::Invalid("Redis disconnected")) => self.reconciled = false,
                    result => result?,
                }
            }
            Step::RolledBack(_) => {
                if io.port.enabled() {
                    self.reconcile(db, io.publish, io.port).await?;
                }
                return Ok((step, AuditResult::Idle));
            }
            Step::Idle | Step::Committed { .. } => (),
        }
        let result = self
            .audit_step(db, io.live, io.audit, io.policy, &now)
            .await?;
        if io.port.enabled()
            && matches!(
                result,
                AuditResult::Compared { removed: 1.., .. }
                    | AuditResult::Compared { repaired: 1.., .. }
            )
        {
            self.check(now(), self.stop_ms)?;
            self.reconcile(db, io.publish, io.port).await?;
        }
        Ok((step, result))
    }
    pub async fn start<E: Endpoint>(
        db: &mut PgConnection,
        source: &mut Source<E>,
        lease: &Lease<'_>,
        settings: &Settings,
        now: impl Fn() -> u64,
    ) -> Result<Option<Self>> {
        Self::start_with_limit(db, source, lease, settings, settings.capacity.get(), now).await
    }
    async fn start_with_limit<E: Endpoint>(
        db: &mut PgConnection,
        source: &mut Source<E>,
        lease: &Lease<'_>,
        settings: &Settings,
        span_limit: usize,
        now: impl Fn() -> u64,
    ) -> Result<Option<Self>> {
        if settings.stop_ms >= settings.ttl_ms {
            return Err("lease stop must precede expiry".into());
        }
        let confirmed = now();
        if !lease.acquire(db, settings.ttl_ms).await? {
            return Ok(None);
        }
        let chain = settings.chain;
        let mut startup = db.begin().await?;
        let db = &mut *startup;
        let mut cursor = Cursor::take(db, chain).await?;
        let previous = cursor.revision - 1;
        let tip = if let Some(tip) = cursor.tip {
            tip
        } else {
            let head = source.head().map_err(|_| "head unavailable")?;
            if now()
                .checked_sub(confirmed)
                .is_none_or(|age| age >= u64::from(settings.stop_ms.get()))
            {
                return Err("lease expired during initial read".into());
            }
            cursor = cursor.cas_at(db, head, source.time_ms(head)).await?;
            head
        };
        let bound = settings.bound;
        let mut committed = Committed::new(bound);
        let start = tip.height.saturating_sub(bound.get());
        let rows=sqlx::query("SELECT DISTINCT block_number,block_hash::bytea FROM market.swaps WHERE chain_no=$1 AND block_number>$2 AND block_number<=$3 ORDER BY block_number")
 .bind(chain).bind(i64::try_from(start).map_err(|_|"invalid range")?).bind(i64::try_from(tip.height).map_err(|_|"invalid tip")?).fetch_all(&mut *db).await?;
        for r in rows {
            committed.record(Block {
                height: r
                    .try_get::<i64, _>(0)?
                    .try_into()
                    .map_err(|_| "invalid height")?,
                hash: r
                    .try_get::<Vec<u8>, _>(1)?
                    .try_into()
                    .map_err(|_| "invalid block hash")?,
            })?;
        }
        committed.record(tip)?;
        let mut queue = Queue::new(settings.capacity);
        if tip.height > 0 {
            queue.push(Range {
                from: start.max(1),
                to: tip.height,
                mode: "recheck".into(),
            });
        }
        let held:Option<i64>=sqlx::query_scalar("SELECT cursor_block FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_held' AND scope=''").bind(chain).fetch_optional(&mut *db).await?;
        let audit = check::Ledger::start(db, cursor, previous, held, confirmed, span_limit).await?;
        if audit.frontier <= tip.height {
            queue.restore(Range {
                from: audit.frontier,
                to: tip.height,
                mode: "range".into(),
            });
        }
        let mut loaded = store::load(db, chain).await?;
        // A directory row gives the database identity, never proof of emission.
        let caip: String =
            sqlx::query_scalar("SELECT caip2 FROM network.chains WHERE chain_no=$1 AND vm='evm'")
                .bind(chain)
                .fetch_one(&mut *db)
                .await?;
        loaded.sources = crate::evm::plan(&caip)
            .map_err(|_| "invalid deployment configuration")?
            .sources;
        let owing = store::owed(db, &loaded.directory).await?;
        let max_span = settings.max_span.get();
        let mut state = State::default();
        state.apply(Signal::Loaded, max_span);
        let mut runner = Self {
            state,
            cursor,
            queue,
            committed,
            bound,
            max_span,
            loaded,
            confirmed: Arc::new(AtomicU64::new(confirmed)),
            marker: held.unwrap_or(-1),
            audit,
            stop_ms: settings.stop_ms,
            verification: settings.verification,
            directory_at: now(),
            owing,
            reconciled: false,
        };
        runner
            .adopt(db, tip.height, &runner.loaded.directory)
            .await?;
        runner.save_marker(db, None).await?;
        startup.commit().await?;
        Ok(Some(runner))
    }
    pub fn directory(&self) -> &store::Directory {
        &self.loaded.directory
    }
    async fn refresh(&mut self, db: &mut PgConnection) -> Result<()> {
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        let next = store::load(&mut tx, self.cursor.chain).await?;
        self.adopt(
            &mut tx,
            self.cursor.tip.ok_or("missing tip")?.height,
            &next.directory,
        )
        .await?;
        self.save_marker(&mut tx, None).await?;
        tx.commit().await?;
        self.loaded.directory = next.directory;
        self.loaded.drafts = next.drafts;
        Ok(())
    }
    async fn settle(
        &mut self,
        db: &mut PgConnection,
        settings: &Settings,
        now: impl Fn() -> u64,
    ) -> Result<()> {
        if now().saturating_sub(self.directory_at) >= settings.refresh_ms.get() {
            self.refresh(db).await?;
            self.directory_at = now();
            self.owing = store::owed(db, &self.loaded.directory).await?;
        }
        while let Some(&id) = self.owing.last() {
            self.check(now(), self.stop_ms)?;
            store::refold(db, self.cursor, &self.loaded.directory, id).await?;
            self.owing.pop();
        }
        Ok(())
    }
    fn check(&mut self, now: u64, stop: NonZeroU32) -> Result<()> {
        if now
            .checked_sub(self.confirmed.load(Ordering::Acquire))
            .is_none_or(|ms| ms >= u64::from(stop.get()))
            || matches!(
                self.state.phase,
                crate::runtime::Phase::Draining | crate::runtime::Phase::Halted { .. }
            )
        {
            self.state.apply(Signal::LeaseLost, self.max_span);
            return Err("lease unconfirmed or chain stopped".into());
        }
        Ok(())
    }
    pub async fn renew(
        &mut self,
        db: &mut PgConnection,
        lease: &Lease<'_>,
        settings: &Settings,
        now: impl Fn() -> u64,
    ) -> Result<()> {
        let asked = now();
        self.check(asked, settings.stop_ms)?;
        if !lease.renew(db, settings.ttl_ms).await? {
            self.state.apply(Signal::LeaseLost, self.max_span);
            return Err("lease lost".into());
        }
        self.check(now(), settings.stop_ms)?;
        self.confirmed.store(asked, Ordering::Release);
        Ok(())
    }
    /// The caller publishes the returned batch only after this future succeeds.
    pub async fn step<E: Endpoint>(
        &mut self,
        db: &mut PgConnection,
        source: &mut Source<E>,
        settings: &Settings,
        now: impl Fn() -> u64,
    ) -> Result<Step> {
        self.check(now(), settings.stop_ms)?;
        self.settle(db, settings, &now).await?;
        let cp = self.cursor.tip.ok_or("missing checkpoint")?;
        match source
            .read(cp, settings.margin, settings.span_step)
            .map_err(|e| {
                source.forget_from(cp.height.saturating_add(1));
                match e {
                    Failure::TooWide => "node refused logs of a single block",
                    Failure::TooLarge => "log answer too large",
                    _ => "range unavailable",
                }
            })? {
            Read::Idle => {
                store::balances::refresh(db, self.cursor, source, self.verification).await?;
                store::windows::refresh(db, self.cursor.chain).await?;
                self.state.apply(Signal::Lag(0), self.max_span);
                Ok(Step::Idle)
            }
            Read::Fork => {
                let head = source
                    .head()
                    .map_err(|_| "head unavailable during fork search")?;
                if head.height < cp.height {
                    return Ok(Step::Idle);
                }
                let found = self.committed.find(|heights| {
                    let mut hashes = HashMap::new();
                    for &height in heights.iter().filter(|&&n| n <= head.height) {
                        let b = source
                            .fork_at(height)
                            .map_err(|_| "fork header unavailable")?;
                        hashes.insert(height, b.hash);
                    }
                    Ok(hashes)
                })?;
                let Some(fork) = found else {
                    self.state
                        .apply(Signal::Halt(Halt::ForkTooDeep), self.max_span);
                    return Err("fork too deep".into());
                };
                let replaced = self.replaced(db, source, fork, head).await?;
                self.check(now(), settings.stop_ms)?;
                let mut tx = db.begin().await?;
                let (cursor, ids) =
                    store::rollback(&mut tx, self.cursor, fork, &self.loaded.directory).await?;
                self.cursor = cursor;
                self.rewind(&mut tx, fork, &replaced).await?;
                self.save_marker(&mut tx, None).await?;
                tx.commit().await?;
                self.committed.truncate(fork.height);
                source.forget_from(fork.height.saturating_add(1));
                self.refresh(db).await?;
                self.loaded.sources.retain(|address, role| {
                    role.ends_with("/factory")
                        || role.ends_with("/poolManager")
                        || self
                            .loaded
                            .directory
                            .contains_key(&alloy_primitives::hex::encode_prefixed(address))
                });
                Ok(Step::RolledBack(ids))
            }
            Read::Ready { tip, logs } => {
                let first = cp.height.checked_add(1).ok_or("range overflow")?;
                let plan = match self.prepare(source, logs, tip, &now, BTreeMap::new()) {
                    Ok(plan) => plan,
                    Err(e) => {
                        // A cached header may be the reason, so read the range again.
                        source.forget_from(first);
                        return Err(e);
                    }
                };
                let quarantined = plan.quarantined;
                let batch = self
                    .commit(db, plan, tip, source.time_ms(tip), Some(first), &now)
                    .await?;
                for s in &batch.swaps {
                    self.committed.record(Block {
                        height: s.at.height,
                        hash: s.at.block_hash,
                    })?;
                }
                self.committed.record(tip)?;
                for (key, (_, d)) in &batch.touched {
                    self.loaded.drafts.insert(key.clone(), d.clone());
                }
                self.queue.push(Range {
                    from: first,
                    to: tip.height,
                    mode: "range".into(),
                });
                self.state.apply(
                    Signal::Lag(
                        source
                            .last_head()
                            .ok_or("head missing")?
                            .saturating_sub(tip.height),
                    ),
                    self.max_span,
                );
                store::balances::refresh(db, self.cursor, source, self.verification).await?;
                store::windows::refresh(db, self.cursor.chain).await?;
                Ok(Step::Committed { batch, quarantined })
            }
        }
    }
}

/// Decoded and verified, not stored yet.
struct Plan {
    batch: Batch,
    quarantined: usize,
    creators: BTreeMap<String, Address>,
    observed: Vec<store::Observation>,
    skipped: store::Skipped,
}
impl Runner {
    /// Chain reads only. A read the node failed ends the run before the cursor
    /// moves past its events. A contract that gives no usable answer is skipped,
    /// and its logs are counted.
    fn prepare(
        &mut self,
        source: &mut Source<impl Endpoint>,
        logs: Vec<crate::evm::Log>,
        tip: Block,
        now: impl Fn() -> u64,
        mut found: BTreeMap<Address, crate::evm::Identity>,
    ) -> Result<Plan> {
        let pairs = ramses_pairs(&self.loaded.sources, &logs);
        let curves = source
            .stable(&pairs, self.verification)
            .map_err(|_| "curve read failed")?;
        let mut sources = self.loaded.sources.clone();
        for log in &logs {
            if let Some(identity) = found.get(&log.emitter) {
                sources.insert(log.emitter, format!("{}/pool", identity.pair));
            }
        }
        let mut decoded = decode(sources, logs, &curves)?;
        let mut skipped = store::Skipped::new();
        if !decoded.unknown.is_empty() {
            let asked = decoded.unknown.iter().map(|l| l.emitter).collect();
            let resolution = source
                .resolve(&asked, &mut decoded.sources, self.verification, tip, now())
                .map_err(|_| "emitter verification failed")?;
            if let Some((emitter, &reason)) = resolution.unresolved.first_key_value() {
                eprintln!(
                    "{} emitters unresolved at block {}, first {emitter}: {reason}",
                    resolution.unresolved.len(),
                    tip.height
                );
                return Err(reason.into());
            }
            found.extend(resolution.found);
            let verified = decode(decoded.sources, decoded.unknown, &curves)?;
            decoded.sources = verified.sources;
            decoded.events.extend(verified.events);
            decoded.quarantine.extend(verified.quarantine);
            for log in verified.unknown {
                if resolution.unanswered.contains(&log.emitter) {
                    *skipped.entry((log.emitter, log.at.height)).or_default() += 1;
                }
            }
        }
        let mut first = BTreeMap::<&str, &Position>::new();
        for event in &decoded.events {
            let at = first.entry(&event.pool).or_insert(&event.at);
            if event.at.revision() < at.revision() {
                *at = &event.at;
            }
        }
        let mut observed = vec![];
        for (pool, identity) in found {
            let key = alloy_primitives::hex::encode_prefixed(pool);
            if self.loaded.directory.contains_key(&key) {
                continue;
            }
            // Without a decoded event there is nothing to store. Ask again at the next one.
            let Some(&first) = first.get(key.as_str()) else {
                decoded.sources.remove(&pool);
                continue;
            };
            if !identity.complete() {
                return Err("pool fee or tick spacing unreadable".into());
            }
            observed.push(store::Observation {
                pool,
                identity,
                first: first.clone(),
            });
        }
        self.loaded.sources = decoded.sources;
        let mut loaded = BTreeMap::new();
        for event in &decoded.events {
            loaded.entry(event.pool.clone()).or_insert_with(|| {
                self.loaded
                    .drafts
                    .get(&event.pool)
                    .cloned()
                    .unwrap_or_default()
            });
        }
        for o in &observed {
            loaded.insert(
                alloy_primitives::hex::encode_prefixed(o.pool),
                o.identity.info.initial.clone(),
            );
        }
        Ok(Plan {
            batch: transform(loaded, decoded.events)?,
            quarantined: decoded.quarantine.len(),
            creators: decoded.creators,
            observed,
            skipped,
        })
    }

    /// One transaction: the pools, their events and the cursor, or none of them.
    async fn commit(
        &mut self,
        db: &mut PgConnection,
        plan: Plan,
        tip: Block,
        ms: Option<u64>,
        marker: Option<u64>,
        now: impl Fn() -> u64,
    ) -> Result<Batch> {
        let Plan {
            mut batch,
            creators,
            observed,
            skipped,
            ..
        } = plan;
        self.check(now(), self.stop_ms)?;
        let mut tx = db.begin().await?;
        if !batch.registered.is_empty() || !observed.is_empty() {
            store::register(
                &mut tx,
                self.cursor,
                &batch.registered,
                &creators,
                &self.loaded.sources,
            )
            .await?;
            store::observe(&mut tx, self.cursor, &observed).await?;
            self.refresh(&mut tx).await?;
        }
        store::skip(&mut tx, self.cursor.chain, &skipped).await?;
        batch.skipped += skipped.values().sum::<usize>();
        let known = &self.loaded.directory;
        let offered = batch.swaps.len();
        batch.swaps.retain(|e| known.contains_key(&e.pool));
        batch.skipped += offered - batch.swaps.len();
        batch.liquidity.retain(|e| known.contains_key(&e.pool));
        batch.reserves.retain(|e| known.contains_key(&e.pool));
        batch.touched.retain(|k, _| known.contains_key(k));
        if marker.is_some() {
            self.save_marker(&mut tx, marker).await?;
        }
        self.check(now(), self.stop_ms)?;
        let next = store::flush_at(
            &mut tx,
            self.cursor,
            tip,
            ms,
            &batch,
            &self.loaded.directory,
            self.bound.get(),
        )
        .await?;
        self.audit.guard(&mut tx, next).await?;
        tx.commit().await?;
        self.cursor = next;
        Ok(batch)
    }
}
