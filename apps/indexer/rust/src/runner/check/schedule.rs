use super::*;
use serde_json::Value;

pub(super) struct Due {
    pub id: String,
    pub kind: String,
    pub reason: String,
    pub emitter: Option<Vec<u8>>,
    pub from: u64,
    pub to: u64,
}
impl Due {
    pub fn needs_confirmation(&self) -> bool {
        self.kind == "disputed" || self.reason == "answered"
    }
}
impl Runner {
    pub(super) async fn schedule<'a>(
        &mut self,
        db: &mut PgConnection,
        head: u64,
        span: NonZeroU64,
        policy: &'a AuditPolicy,
        now: u64,
    ) -> Result<Option<(Range, Scan<'a>)>> {
        let tip = self.cursor.tip.ok_or("missing tip")?.height;
        let current = self.audit.epoch.saturating_add(now as i64);
        let keys=sqlx::query_scalar::<_,i64>("SELECT count(*) FROM network.audit_work WHERE chain_no=$1 AND kind IN ('event','destination')")
            .bind(self.cursor.chain).fetch_one(&mut *db).await? as usize;
        self.audit.saturated = keys >= policy.soft_keys;
        let mut work = None;
        let fresh = |runner: &mut Runner| {
            if runner.audit.saturated {
                return None;
            }
            if now < runner.audit.retry_at {
                return runner.queue.take(head, policy.lag, span);
            }
            runner
                .queue
                .recheck(span)
                .or_else(|| runner.queue.take(head, policy.lag, span))
        };
        if !model::prefer_retry(self.audit.fresh, keys, policy.soft_keys) {
            work = fresh(self);
        }
        let mut retry = None;
        if work.is_none() {
            let row=sqlx::query("SELECT work_id,kind,emitter,from_block,to_block,reason FROM network.audit_work
                WHERE chain_no=$1 AND retry_at<=to_timestamp($2::double precision/1000) AND from_block<=$3
                ORDER BY retry_at,work_id LIMIT 1")
                .bind(self.cursor.chain).bind(current).bind(tip as i64).fetch_optional(&mut *db).await?;
            if let Some(row) = row {
                let due = Due {
                    id: row.try_get(0)?,
                    kind: row.try_get(1)?,
                    emitter: row.try_get(2)?,
                    from: row.try_get::<i64, _>(3)? as u64,
                    to: row.try_get::<i64, _>(4)? as u64,
                    reason: row.try_get(5)?,
                };
                let end = if due.needs_confirmation() {
                    due.from
                } else {
                    due.from.saturating_add(span.get() - 1)
                };
                work = Some(Range {
                    from: due.from,
                    to: due.to.min(end),
                    mode: "retry".into(),
                });
                retry = Some(due);
                self.audit.fresh = 0;
            } else {
                work = fresh(self);
            }
        }
        let Some(mut work) = work else {
            return Ok(None);
        };
        if retry.is_none() {
            self.audit.fresh = self.audit.fresh.saturating_add(1);
        }
        work.to = work.to.min(tip);
        let range = follow::Range {
            from: work.from,
            to: work.to,
        };
        Ok(Some((
            work,
            Scan {
                range,
                now,
                policy,
                keys,
                retry,
                after: current.saturating_add(policy.retry_ms.get() as i64),
            },
        )))
    }

    pub(super) async fn defer(
        &mut self,
        db: &mut PgConnection,
        work: Range,
        scan: &Scan<'_>,
    ) -> Result<AuditResult> {
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        if let Some(due) = &scan.retry {
            sqlx::query("UPDATE network.audit_work SET attempts=attempts+1,retry_at=to_timestamp($3::double precision/1000)
                WHERE chain_no=$1 AND work_id=$2").bind(self.cursor.chain).bind(&due.id).bind(scan.after).execute(&mut *tx).await?;
        } else {
            self.queue.restore(work.clone());
            self.audit.retry_at = scan.now.saturating_add(scan.policy.retry_ms.get());
        }
        self.save_marker(&mut tx, None).await?;
        tx.commit().await?;
        Ok(AuditResult::Retry(work))
    }

    pub(super) async fn mark_disputed(
        &mut self,
        db: &mut PgConnection,
        scan: &Scan<'_>,
        reason: &str,
    ) -> Result<()> {
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        self.dispute(&mut tx, scan.range, reason, scan.policy.max_spans)
            .await?;
        self.audit.saturated = true;
        self.finish_scan(&mut tx, scan, false, false).await?;
        tx.commit().await?;
        Ok(())
    }

    pub(super) async fn retry_emitter(
        &mut self,
        db: &mut PgConnection,
        live: &mut Source<impl Endpoint>,
        scan: &Scan<'_>,
        due: &Due,
    ) -> Result<()> {
        let a = Address::from_slice(due.emitter.as_deref().ok_or("missing emitter")?);
        live.recheck_emitter(a);
        let mut sources = self.loaded.sources.clone();
        let answer = live.resolve(
            &[a].into(),
            &mut sources,
            self.verification,
            self.cursor.tip.ok_or("missing tip")?,
            scan.now,
        );
        let mut tx = db.begin().await?;
        self.fence(&mut tx).await?;
        if answer.is_ok_and(|r| r.unanswered.is_empty() && r.unresolved.is_empty()) {
            sqlx::query("WITH resolved AS (DELETE FROM network.audit_work WHERE chain_no=$1 AND work_id=$2
                RETURNING chain_no,from_block,to_block,emitter)
                INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,emitter,retry_at)
                SELECT chain_no,'backfill','answered',from_block,to_block,emitter,now() FROM resolved
                ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block)")
                .bind(self.cursor.chain).bind(&due.id).execute(&mut *tx).await?;
            self.compact(&mut tx, scan.policy.max_spans).await?;
        } else {
            sqlx::query("UPDATE network.audit_work SET retry_at=to_timestamp($3::double precision/1000)
                +least(interval '1 hour',interval '1 millisecond' * $4::bigint * (1<<least(attempts,10))),
                attempts=attempts+1 WHERE chain_no=$1 AND work_id=$2").bind(self.cursor.chain).bind(&due.id)
                .bind(scan.after).bind(scan.policy.retry_ms.get() as i64).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    pub(super) async fn apply_evidence(
        &self,
        db: &mut PgConnection,
        scan: &Scan<'_>,
        proof: evidence::Evidence,
    ) -> Result<usize> {
        let chain = self.cursor.chain;
        if !proof.done.is_empty() {
            sqlx::query("DELETE FROM network.audit_work WHERE chain_no=$1 AND work_id=ANY($2)")
                .bind(chain)
                .bind(proof.done.into_iter().collect::<Vec<_>>())
                .execute(&mut *db)
                .await?;
        }
        if !proof.moves.is_empty() {
            sqlx::query("INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,block_hash,
                tx_hash,emitter,pool_ref,topic,log_count,retry_at)
                SELECT $1,'destination','moved',h,h,decode(hash,'hex'),decode(tx,'hex'),decode(a,'hex'),
                decode(pool,'hex'),decode(topic,'hex'),max(n),now()
                FROM jsonb_to_recordset($2::jsonb) j(h bigint,hash text,tx text,a text,pool text,topic text,n bigint)
                GROUP BY h,hash,tx,a,pool,topic
                ON CONFLICT(chain_no,work_id) DO UPDATE SET log_count=greatest(w.log_count,excluded.log_count)")
                .bind(chain).bind(Value::Array(proof.moves).to_string()).execute(&mut *db).await?;
        }
        let remaining = proof.unattempted.len();
        let changed=sqlx::query("UPDATE network.audit_work SET attempts=attempts+1,retry_at=to_timestamp($4::double precision/1000)
            WHERE chain_no=$1 AND NOT (work_id=ANY($5)) AND from_block BETWEEN $2 AND $3 AND kind IN ('event','destination')")
            .bind(chain).bind(scan.range.from as i64).bind(scan.range.to as i64).bind(scan.after).bind(proof.unattempted).execute(db).await?;
        Ok(changed.rows_affected() as usize + remaining)
    }

    pub(super) async fn finish_scan(
        &mut self,
        db: &mut PgConnection,
        scan: &Scan<'_>,
        local: bool,
        advance: bool,
    ) -> Result<()> {
        let r = scan.range;
        if (!advance || local)
            && let Some(due) = &scan.retry
        {
            sqlx::query("UPDATE network.audit_work SET attempts=attempts+1,retry_at=to_timestamp($3::double precision/1000)
                WHERE chain_no=$1 AND work_id=$2").bind(self.cursor.chain).bind(&due.id).bind(scan.after).execute(&mut *db).await?;
        }
        if local {
            sqlx::query("INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,emitter,retry_at)
                SELECT DISTINCT $1,'backfill','policy',$2,$3,coalesce(c.address::bytea,p.pool_ref),to_timestamp($4::double precision/1000)
                FROM market.swaps s JOIN market.pools p USING(pool_id,chain_no)
                LEFT JOIN dex.contracts c ON c.deployment_id=p.deployment_id AND c.role='pool_manager' AND p.pool_model='singleton'
                WHERE s.chain_no=$1 AND s.block_number BETWEEN $2 AND $3 AND p.status IN ('discovered','verified')
                ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block),retry_at=excluded.retry_at")
                .bind(self.cursor.chain).bind(r.from as i64).bind(r.to as i64).bind(scan.after).execute(&mut *db).await?;
            self.compact(db, scan.policy.max_spans).await?;
        } else if advance
            && let Some(due) = &scan.retry
            && matches!(due.kind.as_str(), "backfill" | "disputed")
        {
            if due.reason == "legacy" {
                sqlx::query("DELETE FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_item' AND cursor_block=$2")
                    .bind(self.cursor.chain).bind(r.from as i64).execute(&mut *db).await?;
            }
            sqlx::query("WITH previous AS (DELETE FROM network.audit_work WHERE chain_no=$1 AND work_id=$2
                RETURNING chain_no,kind,reason,emitter,pool_ref,to_block)
                INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,emitter,pool_ref,retry_at)
                SELECT chain_no,kind,reason,$3,to_block,emitter,pool_ref,now() FROM previous WHERE to_block>=$3
                ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block)")
                .bind(self.cursor.chain).bind(&due.id).bind((r.to+1) as i64).execute(&mut *db).await?;
        }
        if scan.retry.is_none() {
            self.audit.frontier = model::frontier(self.audit.frontier, r);
            if self.audit.frontier <= self.cursor.tip.ok_or("missing tip")?.height
                && self.queue.oldest().is_none_or(|n| n > self.audit.frontier)
            {
                self.queue.restore(Range {
                    from: self.audit.frontier,
                    to: self.cursor.tip.ok_or("missing tip")?.height,
                    mode: "range".into(),
                });
            }
            self.audit.guard(db, self.cursor).await?;
        }
        self.save_marker(db, None).await
    }
}
