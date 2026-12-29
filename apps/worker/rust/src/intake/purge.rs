use super::*;

impl Intake {
    /// Delete oldest first, preserving keys which expire exactly at the cutoff.
    pub async fn purge(&self, job: &queue::Job, now_ms: i64, batch: i32) -> Result<u64, Error> {
        job.check_tick("idempotency-purge", now_ms, batch)?;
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
