use super::*;

pub enum Alerts {
    Range { stale_s: i32 },
    Account { lookback_s: i32 },
    Digest { max_lines: i32 },
}

const RANGE: &str = concat!(include_str!("range.sql"), include_str!("notify.sql"));
const ACCOUNT: &str = concat!(include_str!("account.sql"), include_str!("notify.sql"));
const DIGEST: &str = include_str!("digest.sql");

impl Intake {
    /// All pages and the terminal marker share the lease fence. Each page is one statement.
    pub async fn alerts(
        &self,
        job: &queue::Job,
        now_ms: i64,
        batch: i32,
        settings: Alerts,
    ) -> Result<i64, Error> {
        let (kind, query, limit, events): (_, _, _, &[Option<&str>]) = match settings {
            Alerts::Range { stale_s } if (1..=31536000).contains(&stale_s) => {
                ("alert-range", RANGE, stale_s, &[None])
            }
            Alerts::Account { lookback_s } if (1..=31536000).contains(&lookback_s) => (
                "alert-account",
                ACCOUNT,
                lookback_s,
                &[Some("new-login"), Some("key-export")],
            ),
            Alerts::Digest { max_lines } if (1..=100).contains(&max_lines) => {
                ("alert-digest", DIGEST, max_lines, &[None])
            }
            _ => return Err(Error::InvalidConfig),
        };
        job.check_tick(kind, now_ms, batch)?;
        self.complete(job, async |conn| {
            let mut made = 0;
            for event in events {
                let mut after = String::from("00000000-0000-0000-0000-000000000000");
                loop {
                    job.renew_on(conn).await?;
                    let mut page = sqlx::query_as::<_, (Option<String>, i64, i64)>(query)
                        .bind(&after)
                        .bind(batch)
                        .bind(now_ms)
                        .bind(limit);
                    if let Some(event) = event {
                        page = page.bind(*event);
                    }
                    let (last, size, count) = page.fetch_one(&mut *conn).await?;
                    made += count;
                    if size < i64::from(batch) {
                        break;
                    }
                    after = last.ok_or(Error::ReceiptNotRecorded)?;
                }
            }
            Ok(made)
        })
        .await
    }
}
