use super::*;
use crate::{evm::Log, follow, fork::Hash, receipts};
use classify::Page;
pub(super) use ledger::Ledger;
use std::collections::BTreeSet;
mod classify;
mod evidence;
mod ledger;
mod model;
mod schedule;

pub struct AuditPolicy {
    pub lag: u64,
    pub span: NonZeroU64,
    pub retry_ms: NonZeroU64,
    pub soft_keys: usize,
    pub hard_keys: usize,
    pub max_spans: usize,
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
type Key = (u64, u32, Hash);
fn key(p: &Position) -> Key {
    (p.height, p.index, p.block_hash)
}

struct Scan<'a> {
    range: follow::Range,
    policy: &'a AuditPolicy,
    now: u64,
    after: i64,
    keys: usize,
    retry: Option<schedule::Due>,
}
impl Scan<'_> {
    fn advances(&self, frontier: u64) -> bool {
        self.retry.is_none() && (self.range.from..=self.range.to).contains(&frontier)
    }
}
impl Runner {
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
        let head = live.last_head().unwrap_or(tip.height);
        let Some((work, scan)) = self
            .schedule(db, head, other.audit_span(policy.span), policy, now())
            .await?
        else {
            if self.audit.saturated {
                return Ok(AuditResult::Retry(Range {
                    from: self.audit.frontier,
                    to: tip.height,
                    mode: "capacity".into(),
                }));
            }
            return Ok(AuditResult::Idle);
        };
        if scan.range.from > scan.range.to {
            self.save_marker(db, None).await?;
            return Ok(AuditResult::Idle);
        }
        if let Some(due) = &scan.retry
            && due.kind == "emitter"
        {
            self.retry_emitter(db, live, &scan, due).await?;
            return Ok(AuditResult::Retry(work));
        }
        let logs = match other.audit_logs(scan.range) {
            Ok(logs) => logs,
            Err(Failure::TooLarge | Failure::TooWide) if scan.range.from == scan.range.to => {
                self.mark_disputed(db, &scan, "dense").await?;
                return Ok(AuditResult::Retry(work));
            }
            Err(_) => return self.defer(db, work, &scan).await,
        };
        if scan
            .retry
            .as_ref()
            .is_some_and(schedule::Due::needs_confirmation)
            && !live
                .confirm_page(other, scan.range, &logs, tip)
                .unwrap_or(false)
        {
            return self.defer(db, work, &scan).await;
        }
        if scan
            .retry
            .as_ref()
            .is_some_and(|due| due.reason == "legacy")
        {
            let keys = logs
                .iter()
                .map(|l| l.at.block_hash.to_vec())
                .collect::<Vec<_>>();
            let indices = logs
                .iter()
                .map(|l| i64::from(l.at.index))
                .collect::<Vec<_>>();
            let txs = logs.iter().map(|l| l.at.tx.to_vec()).collect::<Vec<_>>();
            let unmatched:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM network.checkpoints c
                LEFT JOIN unnest($3::bytea[],$4::bigint[],$5::bytea[]) AS j(hash,idx,tx)
                ON c.scope=encode(j.hash,'base64')||':'||j.idx AND (c.cursor_hash IS NULL OR c.cursor_hash=j.tx)
                WHERE c.chain_no=$1 AND c.dataset='audit_item' AND c.cursor_block=$2 AND c.scope<>'overflow' AND j.idx IS NULL)")
                .bind(self.cursor.chain).bind(scan.range.from as i64).bind(keys).bind(indices).bind(txs).fetch_one(&mut *db).await?;
            if unmatched {
                return self.defer(db, work, &scan).await;
            }
        }
        let ours =
            store::positions(db, self.cursor.chain, scan.range, &self.loaded.directory).await?;
        let page = match self.classify(db, live, &scan, logs, &ours).await {
            Ok(p) => p,
            Err(Error::Invalid("audit capacity")) => {
                return Ok(AuditResult::Retry(Range {
                    mode: "capacity".into(),
                    ..work
                }));
            }
            Err(Error::Invalid(_)) => return self.defer(db, work, &scan).await,
            Err(e) => return Err(e),
        };
        let theirs = page.logs.iter().map(|l| l.at.clone()).collect::<Vec<_>>();
        let Ok(report) =
            receipts::compare_batch(&ours, &theirs, tip.height, self.bound.get(), |tx| {
                other.receipt_blocks(tx).map_err(|_| "receipt unavailable")
            })
        else {
            return self.defer(db, work, &scan).await;
        };
        let mut repaired = 0;
        if !report.repair.is_empty() {
            let positions = report
                .repair
                .iter()
                .map(|&i| theirs[i].clone())
                .collect::<Vec<_>>();
            let Ok(times) = receipts::verify_repair(&positions, scan.range, tip, |h| {
                live.fresh_header(h).map_err(|_| "live header unavailable")
            }) else {
                return self.defer(db, work, &scan).await;
            };
            let repairs = report
                .repair
                .iter()
                .map(|&i| {
                    let mut l = page.logs[i].clone();
                    l.at.time_ms = times[&l.at.height];
                    l
                })
                .collect();
            let Ok(plan) = self.prepare(live, repairs, tip, &now, page.found.clone()) else {
                return self.defer(db, work, &scan).await;
            };
            self.commit(db, plan, tip, None, None, &now).await?;
        }
        if !report.remove.is_empty() {
            self.check(now(), self.stop_ms)?;
            let removed = report.remove.iter().map(|&i| &ours[i]).collect::<Vec<_>>();
            let mut tx = db.begin().await?;
            self.cursor = store::remove(
                &mut tx,
                self.cursor,
                scan.range,
                &removed,
                &self.loaded.directory,
                self.bound.get(),
            )
            .await?;
            self.audit.guard(&mut tx, self.cursor).await?;
            tx.commit().await?;
            self.refresh(db).await?;
        }
        let stored = if report.repair.is_empty() && report.remove.is_empty() {
            ours
        } else {
            let positions =
                store::positions(db, self.cursor.chain, scan.range, &self.loaded.directory).await?;
            let keys = positions
                .iter()
                .map(|p| (key(p), p.tx))
                .collect::<BTreeSet<_>>();
            repaired = report
                .repair
                .iter()
                .filter(|&&i| keys.contains(&(key(&theirs[i]), theirs[i].tx)))
                .count();
            positions
        };
        let proof = match self.evidence(db, live, other, &scan, &page, &stored).await {
            Ok(p) => p,
            Err(Error::Invalid(_)) => evidence::Evidence {
                missing: true,
                ..Default::default()
            },
            Err(e) => return Err(e),
        };
        self.check(now(), self.stop_ms)?;
        let missing = proof.missing;
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        let open = self.apply_evidence(&mut tx, &scan, proof).await?;
        let unsettled =
            (report.unsettled + page.unresolved + report.repair.len() - repaired).max(open);
        let seen = page
            .logs
            .iter()
            .map(|l| key(&l.at))
            .collect::<BTreeSet<_>>();
        let local = stored.iter().any(|p| !seen.contains(&key(p)));
        self.finish_scan(&mut tx, &scan, local, !page.overflow)
            .await?;
        tx.commit().await?;
        if (missing || page.overflow) && repaired == 0 && report.remove.is_empty() {
            return Ok(AuditResult::Retry(if page.overflow {
                Range {
                    mode: "capacity".into(),
                    ..work
                }
            } else {
                work
            }));
        }
        Ok(AuditResult::Compared {
            range: work,
            repaired,
            removed: report.remove.len(),
            held: report.held.len(),
            unsettled,
            excluded: page.excluded,
        })
    }
}
