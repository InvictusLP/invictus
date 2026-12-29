use crate::intake::*;

impl Intake {
    /// Delete oldest first, preserving keys which expire exactly at the cutoff.
    pub async fn purge(&self, job: &queue::Job, now_ms: i64, batch: i32) -> Result<u64, Error> {
        job.check_tick("idempotency-purge", now_ms, batch)?;
        // Event jobs have no scheduler tick of their own to enforce retention.
        // Commit each sweep separately so only one page of terminal rows is locked.
        for kind in ["enrich", "wallet-backfill", "pool-history", "candle-repair"] {
            loop {
                let swept: i64 = self
                    .apply_effect(job, false, async |conn| {
                        job.renew_on(conn).await?;
                        Ok(sqlx::query_scalar("SELECT worker_job.sweep($1,1000)")
                            .bind(kind)
                            .fetch_one(conn)
                            .await?)
                    })
                    .await?;
                if swept < 1000 {
                    break;
                }
            }
        }
        self.complete(job, async |conn| {
            let mut purged = 0;
            loop {
                job.renew_on(conn).await?;
                let deleted = sqlx::query(include_str!("purge.sql"))
                    .bind(now_ms)
                    .bind(batch)
                    .execute(&mut *conn)
                    .await?
                    .rows_affected();
                purged += deleted;
                if deleted < batch as u64 {
                    return Ok(purged);
                }
            }
        })
        .await
    }
}
