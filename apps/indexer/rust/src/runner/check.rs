use super::*;
use crate::{batch::Position, evm::Log, follow, receipts};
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
    },
}
struct Comparison {
    report: receipts::Report,
    repairs: Vec<Log>,
    found: BTreeMap<Address, crate::evm::Identity>,
}

type Key = (u64, u32, crate::fork::Hash);
pub(super) type Pending = BTreeSet<Key>;
const MAX_PENDING: usize = 50_000;

fn key(p: &Position) -> Key {
    (p.height, p.index, p.block_hash)
}

pub(super) async fn pending(db: &mut PgConnection, chain: i16) -> Result<Pending> {
    let rows = sqlx::query_as::<_, (i64, String, Option<Vec<u8>>)>(
        "SELECT cursor_block,split_part(scope,':',2),cursor_hash::bytea
         FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_item' LIMIT $2",
    )
    .bind(chain)
    .bind(MAX_PENDING as i64 + 1)
    .fetch_all(db)
    .await?;
    if rows.len() > MAX_PENDING {
        return Err("audit capacity exceeded".into());
    }
    rows.into_iter()
        .map(|(height, index, hash)| {
            let hash = hash.ok_or("audit capacity exceeded")?;
            Ok((
                height.try_into().map_err(|_| "bad audit height")?,
                index.parse().map_err(|_| "bad audit index")?,
                hash.try_into().map_err(|_| "bad audit hash")?,
            ))
        })
        .collect()
}

impl Runner {
    async fn track(
        &mut self,
        db: &mut PgConnection,
        range: follow::Range,
        ours: &[Position],
        logs: &[Log],
    ) -> Result<bool> {
        let stored: Pending = ours.iter().map(key).collect();
        let seen: Pending = logs.iter().map(|l| key(&l.at)).collect();
        let new: Vec<_> = seen
            .difference(&stored)
            .filter(|k| !self.pending.contains(k))
            .copied()
            .collect();
        let complete = self.pending.iter().all(|k| {
            !(range.from..=range.to).contains(&k.0) || seen.contains(k) || stored.contains(k)
        });
        if new.is_empty() {
            return Ok(complete);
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
            return Err("audit capacity exceeded".into());
        }
        let inserted = sqlx::query(
            "WITH fence AS (SELECT chain_no FROM network.checkpoints
             WHERE chain_no=$1 AND dataset='swaps' AND scope='' AND revision=$2 FOR UPDATE)
             INSERT INTO network.checkpoints(chain_no,dataset,scope,cursor_block,cursor_hash)
             SELECT chain_no,'audit_item',encode(hash,'base64')||':'||idx,height,hash FROM fence
             CROSS JOIN unnest($3::bigint[],$4::bigint[],$5::bytea[]) AS item(height,idx,hash)",
        )
        .bind(self.cursor.chain)
        .bind(self.cursor.revision)
        .bind(new.iter().map(|k| k.0 as i64).collect::<Vec<_>>())
        .bind(new.iter().map(|k| i64::from(k.1)).collect::<Vec<_>>())
        .bind(new.iter().map(|k| k.2.as_slice()).collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
        if inserted.rows_affected() != new.len() as u64 {
            return Err(Error::Cas);
        }
        tx.commit().await?;
        self.pending.extend(new);
        Ok(complete)
    }

    async fn settle_items(&mut self, db: &mut PgConnection, range: follow::Range) -> Result<()> {
        let outside = |k: &Key| !(range.from..=range.to).contains(&k.0);
        if self.pending.iter().all(outside) {
            return Ok(());
        }
        let mut tx = db.begin().await?;
        let deleted = sqlx::query(
            "DELETE FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_item'
             AND cursor_block BETWEEN $2 AND $3 AND EXISTS
             (SELECT FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps'
              AND scope='' AND revision=$4 FOR UPDATE)",
        )
        .bind(self.cursor.chain)
        .bind(range.from as i64)
        .bind(range.to as i64)
        .bind(self.cursor.revision)
        .execute(&mut *tx)
        .await?;
        if deleted.rows_affected() != self.pending.iter().filter(|k| !outside(k)).count() as u64 {
            return Err(Error::Cas);
        }
        self.pending.retain(outside);
        self.save_marker(&mut tx, None).await?;
        tx.commit().await?;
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
            .chain(self.pending.first().map(|k| k.0))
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
    fn compare(
        &self,
        ours: &[Position],
        live: &mut Source<impl Endpoint>,
        other: &mut Source<impl Endpoint>,
        range: follow::Range,
        logs: Vec<Log>,
        now: u64,
    ) -> Result<Comparison> {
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
        let unanswered = logs
            .iter()
            .filter(|l| {
                resolution.unresolved.contains_key(&l.emitter)
                    || resolution.unanswered.contains(&l.emitter)
            })
            .count();
        let logs = logs
            .into_iter()
            .filter(|l| !unknown.contains(&l.emitter) || sources.contains_key(&l.emitter))
            .collect::<Vec<_>>();
        let theirs = logs.iter().map(|l| l.at.clone()).collect::<Vec<_>>();
        let mut report =
            receipts::compare_batch(ours, &theirs, tip.height, self.bound.get(), |tx| {
                other.receipt_blocks(tx).map_err(|_| "receipt unavailable")
            })?;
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
        })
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
        if now() < self.next_retry {
            return Ok(AuditResult::Idle);
        }
        let tip = self.cursor.tip.ok_or("missing tip")?;
        for i in (0..self.held.len()).rev() {
            if self.held[i].1 <= tip.height {
                let (r, _) = self.held.remove(i);
                self.queue.restore(r);
            }
        }
        let head = live.last_head().unwrap_or(tip.height);
        let span = other.audit_span(policy.span);
        let work = if self.prefer_recheck {
            self.queue
                .recheck(span)
                .or_else(|| self.queue.take(head, policy.lag, span))
        } else {
            self.queue
                .take(head, policy.lag, span)
                .or_else(|| self.queue.recheck(span))
        };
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
                self.compare(&ours, live, other, range, logs, now())
            }
            _ => Err("audit evidence unavailable".into()),
        };
        let Ok(Comparison {
            mut report,
            repairs,
            found,
        }) = comparison
        else {
            self.queue.restore(work.clone());
            self.next_retry = now().saturating_add(policy.retry_ms.get());
            self.save_marker(db, None).await?;
            return Ok(AuditResult::Retry(work));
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
            let expected: Pending = repairs.iter().map(|l| key(&l.at)).collect();
            let plan = self.prepare(live, repairs, tip, &now, found)?;
            self.commit(db, plan, tip, None, None, &now).await?;
            let stored: Pending =
                store::positions(db, self.cursor.chain, range, &self.loaded.directory)
                    .await?
                    .iter()
                    .map(key)
                    .collect();
            let missing = expected.difference(&stored).count();
            report.unsettled += missing;
            repaired = expected.len() - missing;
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
        if report.unsettled > 0 {
            self.queue.restore(work.clone());
            self.next_retry = now().saturating_add(policy.retry_ms.get());
        } else {
            self.settle_items(db, range).await?;
        }
        self.save_marker(db, None).await?;
        Ok(AuditResult::Compared {
            range: work,
            repaired,
            removed: report.remove.len(),
            held: report.held.len(),
            unsettled: report.unsettled,
        })
    }
}
