use super::*;

/// Each adapter must supply its own answer. An absent or unknown response is never a miss.
pub enum DisplayAnswer {
    Observed { at: i64, extra: Value },
    NotFound,
    UnsupportedChain,
    NothingDeclared,
    Transient,
}

pub struct DisplayAnswers {
    pub geckoterminal: DisplayAnswer,
    pub trust_wallet: DisplayAnswer,
}

pub(super) type PreparedRows = Vec<(&'static str, i64, String)>;

impl DisplayAnswers {
    pub(super) fn prepare(self) -> Result<Option<PreparedRows>, Error> {
        let mut rows = Vec::with_capacity(2);
        for (source, answer) in [
            ("geckoterminal", self.geckoterminal),
            ("trust-wallet", self.trust_wallet),
        ] {
            match answer {
                DisplayAnswer::Transient => return Ok(None),
                DisplayAnswer::UnsupportedChain if source != "trust-wallet" => {
                    return Err(Error::InvalidConfig);
                }
                DisplayAnswer::NotFound
                | DisplayAnswer::NothingDeclared
                | DisplayAnswer::UnsupportedChain => {}
                DisplayAnswer::Observed { at, extra } => {
                    if !extra.is_object() || !(1..=253_402_300_799).contains(&at) {
                        return Err(Error::InvalidConfig);
                    }
                    let text = extra.to_string();
                    if text.len() > MAX_BYTES {
                        return Err(Error::InvalidConfig);
                    }
                    rows.push((source, at, text));
                }
            }
        }
        Ok(Some(rows))
    }
}

impl Intake {
    /// Settle a failed provider attempt under the same fence as a successful write.
    pub(in crate::intake) async fn retry_display(
        &self,
        lease: &EnrichLease,
    ) -> Result<StoreObservation, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let next = match lease.attempt {
            1..=4 => StoreObservation::RetryScheduled,
            5 => StoreObservation::Exhausted,
            _ => return Err(Error::InvalidConfig),
        };
        let changed: Option<String> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET lease_until=NULL,lease_owner=NULL,last_error='provider_failure',
                finished_at=CASE WHEN attempts=5 THEN clock_timestamp() END,
                state=CASE WHEN attempts=5 THEN 'dead' ELSE 'queued' END,
                terminal_code=CASE WHEN attempts=5 THEN 'provider_failure' END,
                due_at=clock_timestamp()+make_interval(secs=>1 << (attempts-1))
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state='leased' AND terminal_code IS NULL AND lease_until>clock_timestamp()
               AND lease_owner=$5::text::uuid AND fence=$6
             RETURNING due_at::text",
        )
        .bind(&lease.key)
        .bind(lease.source_id)
        .bind(lease.attempt)
        .bind(&lease.payload)
        .bind(&lease.owner)
        .bind(lease.fence)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(due) = changed else {
            return Ok(StoreObservation::LeaseLost);
        };
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        let confirmed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM worker_job.jobs
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND lease_until IS NULL AND due_at::text=$5 AND
               ((attempts=5 AND state='dead' AND terminal_code='provider_failure')
                OR (attempts<5 AND state='queued' AND terminal_code IS NULL)))",
        )
        .bind(&lease.key)
        .bind(lease.source_id)
        .bind(lease.attempt)
        .bind(&lease.payload)
        .bind(due)
        .fetch_one(&mut *tx)
        .await?;
        if !confirmed {
            return Err(Error::ReceiptNotRecorded);
        }
        tx.commit().await?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn typescript_declarations_and_failures() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../tests/fixtures/enrich.json")).unwrap();
        for case in cases {
            let answer = |status: &Value, description: &str| match status.as_u64() {
                Some(200) => DisplayAnswer::Observed {
                    at: 1_700_000_000,
                    extra: json!({"description":description,"links":[],"socials":[]}),
                },
                Some(404) => DisplayAnswer::NotFound,
                Some(429 | 502 | 503) => DisplayAnswer::Transient,
                _ => panic!("unexpected fixture status"),
            };
            let rows = DisplayAnswers {
                geckoterminal: answer(&case["gecko"], "Shown"),
                trust_wallet: answer(&case["trust"], "Listed"),
            }
            .prepare()
            .unwrap();
            assert_eq!(json!(rows.is_none()), case["retry"]);
            let actual: Vec<_> = rows
                .into_iter()
                .flatten()
                .map(|(source, at, text)| {
                    let extra: Value = serde_json::from_str(&text).unwrap();
                    json!({"source":source,"at":at,"extra":extra})
                })
                .collect();
            assert_eq!(json!(actual), case["rows"]);
        }
    }
}
