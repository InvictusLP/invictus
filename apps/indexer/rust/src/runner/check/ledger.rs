use super::*;

pub(in crate::runner) struct Ledger {
    pub frontier: u64,
    pub fresh: usize,
    pub retry_at: u64,
    pub epoch: i64,
    pub saturated: bool,
    pub announced: bool,
    pub summary_at: u64,
    pub span_limit: usize,
}

impl Ledger {
    pub(in crate::runner) async fn start(
        db: &mut PgConnection,
        cursor: Cursor,
        previous: i64,
        held: Option<i64>,
        now: u64,
        span_limit: usize,
    ) -> Result<Self> {
        let tip = cursor.tip.ok_or("missing tip")?.height;
        let (frontier, guard, clock): (Option<i64>, Option<i64>, i64) = sqlx::query_as(
            "SELECT max(cursor_block) FILTER(WHERE dataset='audit_frontier' AND scope=''),
             max(revision) FILTER(WHERE dataset='audit_guard' AND scope='writer'),
             (extract(epoch FROM clock_timestamp())*1000)::bigint FROM network.checkpoints
             WHERE chain_no=$1 AND dataset IN ('audit_frontier','audit_guard')",
        )
        .bind(cursor.chain)
        .fetch_one(&mut *db)
        .await?;
        let end = tip.checked_add(1).ok_or("height overflow")?;
        let mut from = frontier
            .and_then(|n| u64::try_from(n).ok())
            .unwrap_or(end)
            .min(end);
        if guard != Some(previous) || frontier.is_none() {
            if let Some(old) = held.and_then(|n| u64::try_from(n).ok()) {
                from = from.min(old);
            }
            if frontier.is_some() && guard != Some(previous) {
                let trusted: Option<i64> = sqlx::query_scalar(
                    "SELECT cursor_block FROM network.checkpoints
                    WHERE chain_no=$1 AND dataset='audit_guard' AND scope='writer'",
                )
                .bind(cursor.chain)
                .fetch_optional(&mut *db)
                .await?;
                from = from.min(trusted.unwrap_or(0).max(0) as u64).min(tip);
            }
            sqlx::query("WITH legacy AS (
                SELECT cursor_block AS first,max(CASE WHEN scope='overflow' THEN greatest(cursor_block,$2) ELSE cursor_block END) AS last
                FROM network.checkpoints WHERE chain_no=$1 AND dataset='audit_item' AND cursor_block>=0 GROUP BY cursor_block
                UNION ALL SELECT from_block,to_block FROM network.audit_work WHERE chain_no=$1 AND reason='legacy'
            ), buckets AS (SELECT first,last,ntile($3) OVER(ORDER BY first) AS bucket FROM legacy),
            saved AS (
                INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,retry_at)
                SELECT $1,'disputed','legacy',first,max(last),now() FROM (
                    SELECT min(first) AS first,max(last) AS last FROM buckets GROUP BY bucket
                ) spans GROUP BY first
                ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block)
                RETURNING work_id)
                DELETE FROM network.audit_work WHERE chain_no=$1 AND reason='legacy' AND work_id NOT IN (SELECT work_id FROM saved)")
                .bind(cursor.chain).bind(tip as i64).bind(i32::try_from(span_limit).unwrap_or(i32::MAX)).execute(&mut *db).await?;
        }
        let state = Self {
            frontier: from,
            fresh: 0,
            retry_at: 0,
            epoch: clock.saturating_sub(now as i64),
            saturated: false,
            announced: false,
            summary_at: 0,
            span_limit,
        };
        state.guard(db, cursor).await?;
        Ok(state)
    }
    pub(in crate::runner) async fn guard(
        &self,
        db: &mut PgConnection,
        cursor: Cursor,
    ) -> Result<()> {
        sqlx::query("INSERT INTO network.checkpoints AS c(chain_no,dataset,scope,cursor_block,revision)
            VALUES ($1,'audit_guard','writer',$4,$2),($1,'audit_frontier','',$3,0)
            ON CONFLICT(chain_no,dataset,scope) DO UPDATE SET cursor_block=excluded.cursor_block,
            revision=CASE WHEN c.dataset='audit_guard' THEN excluded.revision ELSE c.revision+1 END,updated_at=clock_timestamp()
            WHERE c.cursor_block<>excluded.cursor_block OR (c.dataset='audit_guard' AND c.revision<>excluded.revision)")
            .bind(cursor.chain).bind(cursor.revision).bind(self.frontier as i64)
            .bind(cursor.tip.ok_or("missing tip")?.height as i64).execute(db).await?;
        Ok(())
    }
}

impl Runner {
    pub(super) async fn compact(&self, db: &mut PgConnection, limit: usize) -> Result<()> {
        let excess: Option<(Option<i64>, Option<i64>)> = sqlx::query_as(
            "WITH excess AS (SELECT work_id FROM network.audit_work WHERE chain_no=$1
                AND kind='backfill' ORDER BY from_block,work_id OFFSET $2),
             replaced AS (DELETE FROM network.audit_work w USING excess e
                WHERE w.chain_no=$1 AND w.work_id=e.work_id RETURNING w.from_block,w.to_block)
             SELECT min(from_block),max(to_block) FROM replaced HAVING count(*)>0",
        )
        .bind(self.cursor.chain)
        .bind(limit as i64)
        .fetch_optional(&mut *db)
        .await?;
        if let Some((Some(from), Some(to))) = excess {
            self.dispute(
                db,
                follow::Range {
                    from: from as u64,
                    to: to as u64,
                },
                "capacity",
                limit,
            )
            .await?;
        }
        Ok(())
    }
    pub(in crate::runner) async fn fence(&self, db: &mut PgConnection) -> Result<()> {
        let row = sqlx::query(
            "SELECT FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps'
            AND scope='' AND revision=$2 FOR UPDATE",
        )
        .bind(self.cursor.chain)
        .bind(self.cursor.revision)
        .fetch_optional(db)
        .await?;
        row.ok_or(Error::Cas)?;
        Ok(())
    }
    pub(in crate::runner) async fn save_marker(
        &mut self,
        db: &mut PgConnection,
        next: Option<u64>,
    ) -> Result<()> {
        let debt: Option<i64> = sqlx::query_scalar(
            "SELECT min(from_block) FROM network.audit_work WHERE chain_no=$1 AND kind<>'excluded'",
        )
        .bind(self.cursor.chain)
        .fetch_one(&mut *db)
        .await?;
        let oldest = self
            .queue
            .oldest()
            .into_iter()
            .chain(next)
            .chain(debt.map(|h| h as u64))
            .chain(
                self.cursor
                    .tip
                    .filter(|t| t.height >= self.audit.frontier)
                    .map(|_| self.audit.frontier),
            )
            .min();
        let target = oldest.map_or(-1, |n| n as i64);
        if self.marker == target {
            return Ok(());
        }
        let saved=sqlx::query("INSERT INTO network.checkpoints AS c(chain_no,dataset,scope,cursor_block)
            SELECT chain_no,'audit_held','',$2 FROM network.checkpoints WHERE chain_no=$1 AND dataset='swaps'
            AND scope='' AND revision=$3 FOR UPDATE ON CONFLICT(chain_no,dataset,scope) DO UPDATE
            SET cursor_block=excluded.cursor_block,revision=c.revision+1,updated_at=clock_timestamp()
            WHERE c.cursor_block=$4").bind(self.cursor.chain).bind(target).bind(self.cursor.revision).bind(self.marker).execute(db).await?;
        if saved.rows_affected() != 1 {
            return Err(Error::Cas);
        }
        self.marker = target;
        Ok(())
    }

    pub(in crate::runner) async fn summary(
        &mut self,
        db: &mut PgConnection,
        now: u64,
    ) -> Result<Option<String>> {
        if self.audit.summary_at == 0 {
            self.audit.summary_at = now.saturating_add(60_000);
            return Ok(None);
        }
        if now < self.audit.summary_at {
            return Ok(None);
        }
        self.audit.summary_at = now.saturating_add(60_000);
        let groups:Vec<(String,String,i64,i64,Option<i64>)>=sqlx::query_as(
            "SELECT kind,reason,count(*),min(from_block),(array_agg(to_block ORDER BY from_block))[1]
             FROM network.audit_work WHERE chain_no=$1 GROUP BY kind,reason ORDER BY min(from_block)")
            .bind(self.cursor.chain).fetch_all(db).await?;
        Ok(Some(format!(
            "frontier={} oldest_owed={} saturated={} spans(kind,reason,count,oldest_from,to)={groups:?}",
            self.audit.frontier, self.marker, self.audit.saturated
        )))
    }

    pub(super) async fn dispute(
        &self,
        db: &mut PgConnection,
        r: follow::Range,
        reason: &str,
        limit: usize,
    ) -> Result<()> {
        sqlx::query("WITH prior AS (
            SELECT min(from_block) AS first,max(to_block) AS last,count(*) AS n FROM network.audit_work
            WHERE chain_no=$1 AND kind='disputed' AND reason=$4
        ), saved AS (
            INSERT INTO network.audit_work AS w(chain_no,kind,reason,from_block,to_block,retry_at)
            SELECT $1,'disputed',$4,CASE WHEN n>=$5 THEN least(first,$2) ELSE $2 END,
            CASE WHEN n>=$5 THEN greatest(last,$3) ELSE $3 END,now() FROM prior
            ON CONFLICT(chain_no,work_id) DO UPDATE SET to_block=greatest(w.to_block,excluded.to_block)
            RETURNING work_id
        ) DELETE FROM network.audit_work WHERE chain_no=$1 AND kind='disputed' AND reason=$4
            AND (SELECT n FROM prior)>=$5 AND work_id<>(SELECT work_id FROM saved)")
            .bind(self.cursor.chain).bind(r.from as i64).bind(r.to as i64).bind(reason).bind(limit as i64).execute(db).await?;
        Ok(())
    }
}
