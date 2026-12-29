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
}

impl Runner {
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
        tip: Block,
    ) -> Result<Comparison> {
        let mut contracts = BTreeSet::new();
        let mut singletons = BTreeSet::new();
        for key in self.loaded.directory.keys() {
            if let Some((_, id)) = key.split_once(':') {
                singletons.insert(
                    alloy_primitives::hex::decode_to_array(id).map_err(|_| "invalid pool id")?,
                );
            } else {
                contracts.insert(key.parse().map_err(|_| "invalid contract")?);
            }
        }
        let logs = other
            .audit_logs(range)
            .map_err(|_| "audit source failed")?
            .into_iter()
            .filter(|l| receipts::in_scope(l, &contracts, &singletons))
            .collect::<Vec<_>>();
        let theirs = logs.iter().map(|l| l.at.clone()).collect::<Vec<_>>();
        let report = receipts::compare(ours, &theirs, tip.height, self.bound.get(), |tx| {
            other.receipt_block(tx).map_err(|_| "receipt unavailable")
        })?;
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
        Ok(Comparison { report, repairs })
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
        let span = policy.span;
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
        let Ok(Comparison { report, repairs }) = self.compare(&ours, live, other, range, tip)
        else {
            self.queue.restore(work.clone());
            self.next_retry = now().saturating_add(policy.retry_ms.get());
            self.save_marker(db, None).await?;
            return Ok(AuditResult::Retry(work));
        };
        if let Some(newest) = report.held.iter().map(|&i| ours[i].height).max() {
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
        if !repairs.is_empty() {
            let (batch, _) = self.prepare(db, live, repairs, self.stop_ms, &now).await?;
            self.check(now(), self.stop_ms)?;
            self.cursor = store::flush(
                db,
                self.cursor,
                tip,
                &batch,
                &self.loaded.directory,
                self.bound.get(),
            )
            .await?;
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
            self.loaded = store::load(db, self.cursor.chain).await?;
        }
        self.save_marker(db, None).await?;
        Ok(AuditResult::Compared {
            range: work,
            repaired: report.repair.len(),
            removed: report.remove.len(),
            held: report.held.len(),
            unsettled: report.unsettled,
        })
    }
}
