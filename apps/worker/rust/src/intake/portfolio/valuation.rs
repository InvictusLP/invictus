use crate::intake::*;

pub struct Report {
    pub valued: i64,
    pub skipped: i64,
    pub dropped: u64,
}

impl Intake {
    pub async fn value_positions(
        &self,
        job: &queue::Job,
        now_ms: i64,
        batch: i32,
    ) -> Result<Report, Error> {
        job.check_tick("position-valuation", now_ms, batch)?;
        self.complete(job, async |conn| {
            let mut after = String::from("00000000-0000-0000-0000-000000000000");
            let mut valued = 0;
            let mut skipped = 0;
            loop {
                job.renew_on(conn).await?;
                let (last, size, stored): (Option<String>, i64, i64) =
                    sqlx::query_as(include_str!("valuation.sql"))
                        .bind(&after)
                        .bind(batch)
                        .bind(now_ms)
                        .fetch_one(&mut *conn)
                        .await?;
                valued += stored;
                skipped += size - stored;
                if size < i64::from(batch) {
                    break;
                }
                after = last.ok_or(Error::ReceiptNotRecorded)?;
            }
            let dropped = sqlx::query(
                "DELETE FROM portfolio.valuations v USING portfolio.holdings h
                WHERE h.id=v.holding_id AND h.status='closed'",
            )
            .execute(conn)
            .await?
            .rows_affected();
            Ok(Report {
                valued,
                skipped,
                dropped,
            })
        })
        .await
    }
}
