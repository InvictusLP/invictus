//! One chain under a confirmed lease. A failure ends the run. Restart
//! reconstructs the directory, canonical hashes and pending audit range from SQL.
use crate::{
    adapters::{decode, ramses_pairs},
    audit::{Queue, Range},
    batch::{Batch, transform},
    evm::{Endpoint, Read, Source},
    fork::{Block, Committed},
    runtime::{Halt, Signal, State},
    store::{self, Cursor, Error, Lease, Loaded},
};
use sqlx::{PgConnection, Row};
use std::{
    collections::{BTreeMap, HashMap},
    num::{NonZeroU32, NonZeroU64, NonZeroUsize},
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
    confirmed: u64,
    marker: i64,
    next_retry: u64,
    prefer_recheck: bool,
    held: Vec<(Range, u64)>,
    stop_ms: NonZeroU32,
    capacity: NonZeroUsize,
    verification: crate::evm::Limits,
}
pub enum Step {
    Idle,
    RolledBack(Vec<i64>),
    Committed { batch: Batch, quarantined: usize },
}
mod check;
pub use check::{AuditPolicy, AuditResult};
pub struct Settings {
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
    pub async fn start<E: Endpoint>(
        db: &mut PgConnection,
        source: &mut Source<E>,
        lease: &Lease<'_>,
        settings: &Settings,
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
        let mut cursor = Cursor::take(db, chain).await?;
        let tip = if let Some(tip) = cursor.tip {
            tip
        } else {
            let head = source.head().map_err(|_| "head unavailable")?;
            cursor = cursor.cas(db, head).await?;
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
        if let Some(from) = held
            .and_then(|n| u64::try_from(n).ok())
            .filter(|&n| n <= tip.height && tip.height > 0)
        {
            queue.restore(Range {
                from: from.max(1),
                to: tip.height,
                mode: "recheck".into(),
            });
        }
        let loaded = store::load(db, chain).await?;
        let max_span = settings.max_span.get();
        let mut state = State::default();
        state.apply(Signal::Loaded, max_span);
        Ok(Some(Self {
            state,
            cursor,
            queue,
            committed,
            bound,
            max_span,
            loaded,
            confirmed,
            marker: held.unwrap_or(-1),
            next_retry: 0,
            prefer_recheck: false,
            held: vec![],
            stop_ms: settings.stop_ms,
            capacity: settings.capacity,
            verification: settings.verification,
        }))
    }
    pub fn directory(&self) -> &store::Directory {
        &self.loaded.directory
    }
    fn check(&mut self, now: u64, stop: NonZeroU32) -> Result<()> {
        if now
            .checked_sub(self.confirmed)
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
        self.confirmed = asked;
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
        let cp = self.cursor.tip.ok_or("missing checkpoint")?;
        match source
            .read(cp, settings.margin, settings.span_step)
            .map_err(|_| {
                source.forget_from(cp.height.saturating_add(1));
                "range unavailable"
            })? {
            Read::Idle => {
                self.state.apply(Signal::Lag(0), self.max_span);
                Ok(Step::Idle)
            }
            Read::Fork => {
                let head = source
                    .head()
                    .map_err(|_| "head unavailable during fork search")?;
                let found = self.committed.find(|heights| {
                    let mut hashes = HashMap::new();
                    for &height in heights.iter().filter(|&&n| n <= head.height) {
                        let b = source.at(height).map_err(|_| "fork header unavailable")?;
                        hashes.insert(height, b.hash);
                    }
                    Ok(hashes)
                })?;
                let Some(fork) = found else {
                    self.state
                        .apply(Signal::Halt(Halt::ForkTooDeep), self.max_span);
                    return Err("fork too deep".into());
                };
                self.check(now(), settings.stop_ms)?;
                let (cursor, ids) =
                    store::rollback(db, self.cursor, fork, &self.loaded.directory).await?;
                self.cursor = cursor;
                self.committed.truncate(fork.height);
                source.forget_from(fork.height.saturating_add(1));
                self.loaded = store::load(db, cursor.chain).await?;
                Ok(Step::RolledBack(ids))
            }
            Read::Ready { tip, logs } => {
                let (batch, quarantined) = self
                    .prepare(db, source, logs, settings.stop_ms, &now)
                    .await?;
                let first = cp.height.checked_add(1).ok_or("range overflow")?;
                self.save_marker(db, Some(first)).await?;
                self.check(now(), settings.stop_ms)?;
                self.cursor = store::flush(
                    db,
                    self.cursor,
                    tip,
                    &batch,
                    &self.loaded.directory,
                    self.bound.get(),
                )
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
                Ok(Step::Committed { batch, quarantined })
            }
        }
    }
}

impl Runner {
    async fn prepare(
        &mut self,
        db: &mut PgConnection,
        source: &mut Source<impl Endpoint>,
        logs: Vec<crate::evm::Log>,
        stop: NonZeroU32,
        now: impl Fn() -> u64,
    ) -> Result<(Batch, usize)> {
        let pairs = ramses_pairs(&self.loaded.sources, &logs);
        let curves = source
            .stable(&pairs, self.verification)
            .map_err(|_| "curve read failed")?;
        let mut decoded = decode(self.loaded.sources.clone(), logs, &curves)?;
        if !decoded.unknown.is_empty() {
            let asked = decoded.unknown.iter().map(|l| l.emitter).collect();
            source
                .resolve(&asked, &mut decoded.sources, self.verification, now())
                .map_err(|_| "emitter verification failed")?;
            let verified = decode(decoded.sources, decoded.unknown, &curves)?;
            decoded.sources = verified.sources;
            decoded.events.extend(verified.events);
            decoded.quarantine.extend(verified.quarantine);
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
        let mut batch = transform(loaded, decoded.events)?;
        if !batch.registered.is_empty() {
            self.check(now(), stop)?;
            store::register(
                db,
                self.cursor,
                &batch.registered,
                &decoded.creators,
                &self.loaded.sources,
            )
            .await?;
            self.loaded = store::load(db, self.cursor.chain).await?;
        }
        let known = &self.loaded.directory;
        let offered = batch.swaps.len();
        batch.swaps.retain(|e| known.contains_key(&e.pool));
        batch.skipped += offered - batch.swaps.len();
        batch.liquidity.retain(|e| known.contains_key(&e.pool));
        batch.reserves.retain(|e| known.contains_key(&e.pool));
        batch.touched.retain(|k, _| known.contains_key(k));
        Ok((batch, decoded.quarantine.len()))
    }
}
