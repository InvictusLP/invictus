use super::*;
use crate::fork::Hash;
use crate::{batch::Position, evm::Log, follow, receipts};
mod evidence;
use std::collections::BTreeSet;

pub struct AuditPolicy {
    pub lag: u64,
    pub span: NonZeroU64,
    pub retry_ms: NonZeroU64,
}
#[derive(Debug)]
pub enum AuditResult {
    Idle,
    Retry(Range),
    Compared {
        range: Range,
        repaired: usize,
        removed: usize,
        held: usize,
        unsettled: usize,
        excluded: usize,
    },
}
struct Comparison {
    report: receipts::Report,
    repairs: Vec<Log>,
    found: BTreeMap<Address, crate::evm::Identity>,
    done: BTreeSet<Key>,
    excluded: usize,
    absent: bool,
    cached_until: Option<u64>,
}

type Key = (u64, u32, Hash);
pub(super) type Pending = BTreeMap<Key, (Option<Hash>, u64)>;
const MAX_PENDING: usize = 50_000;
const MISSING_PER_STEP: usize = 3;
const FRESH_PER_RETRY: usize = 7;

fn key(p: &Position) -> Key {
    (p.height, p.index, p.block_hash)
}

pub(super) async fn pending(db: &mut PgConnection, chain: i16) -> Result<(Pending, Option<u64>)> {
    let rows = sqlx::query_as::<_, (i64, String, Option<Vec<u8>>, Option<Vec<u8>>)>(
        "SELECT cursor_block,split_part(scope,':',2),
         CASE WHEN scope<>'overflow' THEN decode(split_part(scope,':',1),'base64') END,cursor_hash::bytea
         FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_item' LIMIT $2",
    )
    .bind(chain)
    .bind(MAX_PENDING as i64 + 1)
    .fetch_all(db)
    .await?;
    let mut items = Pending::new();
    let mut saturated = None;
    for (height, index, block, transaction) in rows {
        let height = height.try_into().map_err(|_| "bad audit height")?;
        let Some(hash) = block else {
            saturated = Some(height);
            continue;
        };
        let tx = transaction.filter(|tx| *tx != hash);
        let k = (
            height,
            index.parse().map_err(|_| "bad audit index")?,
            hash.try_into().map_err(|_| "bad audit hash")?,
        );
        items.insert(
            k,
            (
                tx.map(|tx| tx.try_into().map_err(|_| "bad audit transaction"))
                    .transpose()?,
                0,
            ),
        );
    }
    Ok((items, saturated))
}

impl Runner {
    async fn track(
        &mut self,
        db: &mut PgConnection,
        range: follow::Range,
        ours: &[Position],
        logs: &[Log],
    ) -> Result<bool> {
        let stored: BTreeSet<_> = ours.iter().map(key).collect();
        let new: BTreeMap<_, _> = logs
            .iter()
            .map(|l| (key(&l.at), l.at.tx))
            .filter(|(k, _)| !stored.contains(k) && !self.pending.contains_key(k))
            .collect();
        if new.is_empty() {
            return Ok(true);
        }
        let mut tx = db.begin().await?;
        self.save_marker(&mut tx, Some(range.from)).await?;
        if self.pending.len() + new.len() > MAX_PENDING {
            let saved = sqlx::query(
                "INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block)
                 SELECT chain_no,'audit_item','overflow',$2 FROM network.checkpoints
                 WHERE chain_no=$1 AND dataset='swaps' AND scope='' AND revision=$3 FOR UPDATE",
            )
            .bind(self.cursor.chain)
            .bind(range.from as i64)
            .bind(self.cursor.revision)
            .execute(&mut *tx)
            .await?;
            if saved.rows_affected() != 1 {
                return Err(Error::Cas);
            }
            tx.commit().await?;
            self.saturated = Some(range.from);
            return Ok(false);
        }
        let inserted = sqlx::query(
            "WITH fence AS (SELECT chain_no FROM network.checkpoints
             WHERE chain_no=$1 AND dataset='swaps' AND scope='' AND revision=$2 FOR UPDATE)
             INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block,cursor_hash)
             SELECT chain_no,'audit_item',encode(hash,'base64')||':'||idx,height,tx FROM fence
             CROSS JOIN unnest($3::bigint[],$4::bigint[],$5::bytea[],$6::bytea[]) AS item(height,idx,hash,tx)",
        )
        .bind(self.cursor.chain)
        .bind(self.cursor.revision)
        .bind(new.keys().map(|k| k.0 as i64).collect::<Vec<_>>())
        .bind(new.keys().map(|k| i64::from(k.1)).collect::<Vec<_>>())
        .bind(new.keys().map(|k| k.2.as_slice()).collect::<Vec<_>>())
        .bind(new.values().map(|tx| tx.as_slice()).collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
        if inserted.rows_affected() != new.len() as u64 {
            return Err(Error::Cas);
        }
        tx.commit().await?;
        self.pending
            .extend(new.into_iter().map(|(k, tx)| (k, (Some(tx), 0))));
        Ok(true)
    }

    pub(super) async fn discharge(
        &mut self,
        db: &mut PgConnection,
        done: &BTreeSet<Key>,
    ) -> Result<()> {
        if done.is_empty() {
            return Ok(());
        }
        let deleted = sqlx::query(
            "DELETE FROM network.checkpoints USING unnest($2::bytea[],$3::bigint[]) AS item(hash,idx)
             WHERE chain_no=$1 AND dataset='audit_item' AND scope=encode(hash,'base64')||':'||idx AND EXISTS
             (SELECT FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps'
              AND scope='' AND revision=$4 FOR UPDATE)",
        )
        .bind(self.cursor.chain)
        .bind(done.iter().map(|k| k.2.as_slice()).collect::<Vec<_>>())
        .bind(done.iter().map(|k| i64::from(k.1)).collect::<Vec<_>>())
        .bind(self.cursor.revision)
        .execute(db)
        .await?;
        if deleted.rows_affected() != done.len() as u64 {
            return Err(Error::Cas);
        }
        for k in done {
            self.pending.remove(k);
        }
        Ok(())
    }

    // Guard the debt against lease takeover with the current swaps revision.
    pub(super) async fn save_marker(
        &mut self,
        db: &mut PgConnection,
        next: Option<u64>,
    ) -> Result<()> {
        let oldest = self
            .held
            .iter()
            .map(|(r, _)| r.from)
            .chain(self.queue.oldest())
            .chain(self.pending.keys().next().map(|k| k.0))
            .chain(self.delayed.iter().map(|(r, _)| r.from))
            .chain(self.saturated)
            .chain(next)
            .min();
        let target = oldest
            .map(i64::try_from)
            .transpose()
            .map_err(|_| "bad audit height")?
            .unwrap_or(-1);
        if target == self.marker {
            return Ok(());
        }
        let saved = sqlx::query(
            "INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block)
            SELECT chain_no,'audit_held','',$2 FROM network.checkpoints
            WHERE chain_no=$1 AND dataset='swaps' AND scope='' AND revision=$3 FOR UPDATE
            ON CONFLICT (chain_no,dataset,scope) DO UPDATE SET cursor_block=excluded.cursor_block,
            revision=network.checkpoints.revision+1,updated_at=clock_timestamp()
            WHERE network.checkpoints.cursor_block=$4",
        )
        .bind(self.cursor.chain)
        .bind(target)
        .bind(self.cursor.revision)
        .bind(self.marker)
        .execute(db)
        .await?;
        if saved.rows_affected() != 1 {
            return Err(Error::Cas);
        }
        self.marker = target;
        Ok(())
    }
    async fn compare(
        &mut self,
        db: &mut PgConnection,
        ours: &[Position],
        live: &mut Source<impl Endpoint>,
        other: &mut Source<impl Endpoint>,
        page: (follow::Range, Vec<Log>),
        now: u64,
    ) -> Result<Comparison> {
        let (range, logs) = page;
        let tip = self.cursor.tip.ok_or("missing tip")?;
        let mut sources = self.loaded.sources.clone();
        let unknown = logs
            .iter()
            .filter(|l| {
                !self
                    .loaded
                    .directory
                    .contains_key(&alloy_primitives::hex::encode_prefixed(l.emitter))
            })
            .map(|l| l.emitter)
            .collect::<BTreeSet<_>>();
        let resolution = live
            .resolve(&unknown, &mut sources, self.verification, tip, now)
            .map_err(|_| "audit verification unavailable")?;
        let foreign = unknown
            .iter()
            .filter(|a| {
                !sources.contains_key(*a)
                    && !resolution.unresolved.contains_key(*a)
                    && !resolution.unanswered.contains(*a)
            })
            .copied()
            .collect();
        let skips = self.exclusions(db, &logs, &foreign).await?;
        let excluded = skips.len();
        let mut done = skips.clone();
        done.extend(self.absent(range, ours, &logs, live, other, now)?);
        let seen: BTreeSet<_> = logs.iter().map(|l| key(&l.at)).collect();
        done.extend(
            ours.iter()
                .map(key)
                .filter(|k| self.pending.contains_key(k) && seen.contains(k)),
        );
        let absent = self.pending.keys().any(|k| {
            (range.from..=range.to).contains(&k.0) && !seen.contains(k) && !done.contains(k)
        });
        let unanswered = logs
            .iter()
            .filter(|l| {
                resolution.unresolved.contains_key(&l.emitter)
                    || resolution.unanswered.contains(&l.emitter)
            })
            .count();
        let logs = logs
            .into_iter()
            .filter(|l| !skips.contains(&key(&l.at)))
            .filter(|l| !unknown.contains(&l.emitter) || sources.contains_key(&l.emitter))
            .collect::<Vec<_>>();
        let theirs = logs.iter().map(|l| l.at.clone()).collect::<Vec<_>>();
        let mut report =
            receipts::compare_batch(ours, &theirs, tip.height, self.bound.get(), |tx| {
                other.receipt_blocks(tx).map_err(|_| "receipt unavailable")
            })?;
        let cached_until = if unanswered > 0
            && resolution.unresolved.is_empty()
            && report.unsettled == 0
            && report.held.is_empty()
            && report.repair.is_empty()
            && !absent
        {
            live.first_recheck(self.verification)
        } else {
            None
        };
        report.unsettled += unanswered;
        let wanted = report.repair.iter().copied().collect::<BTreeSet<_>>();
        let mut repairs = logs
            .into_iter()
            .enumerate()
            .filter_map(|(i, log)| wanted.contains(&i).then_some(log))
            .collect::<Vec<_>>();
        if !repairs.is_empty() {
            let positions = repairs.iter().map(|l| l.at.clone()).collect::<Vec<_>>();
            let times = receipts::verify_repair(&positions, range, tip, |height| {
                live.fresh_header(height)
                    .map_err(|_| "live header unavailable")
            })?;
            for l in &mut repairs {
                l.at.time_ms = *times.get(&l.at.height).ok_or("missing repair time")?
            }
        }
        Ok(Comparison {
            report,
            repairs,
            found: resolution.found,
            done,
            excluded,
            absent,
            cached_until,
        })
    }
    fn delay(&mut self, work: Range, after: u64) {
        if self.delayed.len() >= self.capacity.get()
            && let Some((last, at)) = self.delayed.back_mut()
        {
            last.from = last.from.min(work.from);
            last.to = last.to.max(work.to);
            *at = (*at).min(after);
        } else {
            self.delayed.push_back((work, after));
        }
    }
    /// The other source is the independent audit operator, configured with
    /// stored swap topics only. Read failures defer the range, never its peers.
    pub async fn audit_step(
        &mut self,
        db: &mut PgConnection,
        live: &mut Source<impl Endpoint>,
        other: &mut Source<impl Endpoint>,
        policy: &AuditPolicy,
        now: impl Fn() -> u64,
    ) -> Result<AuditResult> {
        self.check(now(), self.stop_ms)?;
        let tip = self.cursor.tip.ok_or("missing tip")?;
        if let Some(from) = self.saturated {
            self.save_marker(db, None).await?;
            return Ok(AuditResult::Retry(Range {
                from,
                to: tip.height,
                mode: "capacity".into(),
            }));
        }
        for i in (0..self.held.len()).rev() {
            if self.held[i].1 <= tip.height {
                let (r, _) = self.held.remove(i);
                self.queue.restore(r);
            }
        }
        let head = live.last_head().unwrap_or(tip.height);
        let span = other.audit_span(policy.span);
        let current = now();
        let due = self.delayed.iter().position(|(_, at)| *at <= current);
        let mut work = if due.is_some() && self.fresh >= FRESH_PER_RETRY {
            None
        } else if now() < self.next_retry {
            self.queue.take(head, policy.lag, span)
        } else if self.prefer_recheck {
            self.queue
                .recheck(span)
                .or_else(|| self.queue.take(head, policy.lag, span))
        } else {
            self.queue
                .take(head, policy.lag, span)
                .or_else(|| self.queue.recheck(span))
        };
        if work.is_none()
            && let Some((mut retry, at)) = due.and_then(|i| self.delayed.remove(i))
        {
            let end = retry.from.saturating_add(span.get() - 1);
            if end < retry.to {
                self.delayed.push_front((
                    Range {
                        from: end + 1,
                        ..retry.clone()
                    },
                    at,
                ));
                retry.to = end;
            }
            work = Some(retry);
            self.fresh = 0;
        } else if work.is_some() {
            self.fresh = self.fresh.saturating_add(1);
        }
        let Some(mut work) = work else {
            return Ok(AuditResult::Idle);
        };
        self.prefer_recheck = !self.prefer_recheck;
        work.to = work.to.min(tip.height);
        if work.from > work.to {
            self.save_marker(db, None).await?;
            return Ok(AuditResult::Idle);
        }
        let range = follow::Range {
            from: work.from,
            to: work.to,
        };
        let ours = store::positions(db, self.cursor.chain, range, &self.loaded.directory).await?;
        let comparison = match other.audit_logs(range) {
            Ok(logs) if self.track(db, range, &ours, &logs).await? => {
                self.compare(db, &ours, live, other, (range, logs), now())
                    .await
            }
            _ => Err("audit evidence unavailable".into()),
        };
        let Comparison {
            mut report,
            repairs,
            found,
            mut done,
            excluded,
            absent,
            cached_until,
        } = match comparison {
            Ok(c) => c,
            Err(Error::Invalid(_)) => {
                let after = now().saturating_add(policy.retry_ms.get());
                if self.queue.oldest().is_none() && self.delayed.is_empty() {
                    self.queue.restore(work.clone());
                    self.next_retry = after;
                } else {
                    self.delay(work.clone(), after);
                }
                self.save_marker(db, None).await?;
                return Ok(AuditResult::Retry(work));
            }
            Err(error) => return Err(error),
        };
        if report.unsettled == 0
            && let Some(newest) = report.held.iter().map(|&i| ours[i].height).max()
        {
            self.held
                .push((work.clone(), newest.saturating_add(self.bound.get())));
            if self.held.len() > self.capacity.get() {
                let (r, ready) = self.held.remove(0);
                let (first, at) = &mut self.held[0];
                first.from = first.from.min(r.from);
                first.to = first.to.max(r.to);
                *at = (*at).max(ready);
            }
        }
        let mut repaired = 0;
        if !repairs.is_empty() {
            let expected: BTreeSet<_> = repairs.iter().map(|l| key(&l.at)).collect();
            let plan = self.prepare(live, repairs, tip, &now, found)?;
            self.commit(db, plan, tip, None, None, &now).await?;
            let stored: BTreeSet<_> =
                store::positions(db, self.cursor.chain, range, &self.loaded.directory)
                    .await?
                    .iter()
                    .map(key)
                    .collect();
            let missing = expected.difference(&stored).count();
            report.unsettled += missing;
            repaired = expected.len() - missing;
            done.extend(
                expected
                    .intersection(&stored)
                    .filter(|k| self.pending.contains_key(k))
                    .copied(),
            );
        }
        if !report.remove.is_empty() {
            self.check(now(), self.stop_ms)?;
            let removed = report.remove.iter().map(|&i| &ours[i]).collect::<Vec<_>>();
            self.cursor = store::remove(
                db,
                self.cursor,
                range,
                &removed,
                &self.loaded.directory,
                self.bound.get(),
            )
            .await?;
            self.refresh(db).await?;
        }
        let mut tx = db.begin().await?;
        self.discharge(&mut tx, &done).await?;
        let open = self
            .pending
            .keys()
            .filter(|k| (range.from..=range.to).contains(&k.0))
            .count();
        report.unsettled = report.unsettled.max(open);
        if report.unsettled > 0 {
            self.delay(
                work.clone(),
                now()
                    .saturating_add(policy.retry_ms.get())
                    .max(cached_until.unwrap_or_default()),
            );
        }
        self.save_marker(&mut tx, None).await?;
        tx.commit().await?;
        if absent && repaired == 0 && report.remove.is_empty() {
            return Ok(AuditResult::Retry(work));
        }
        Ok(AuditResult::Compared {
            range: work,
            repaired,
            removed: report.remove.len(),
            held: report.held.len(),
            unsettled: report.unsettled,
            excluded,
        })
    }
}
