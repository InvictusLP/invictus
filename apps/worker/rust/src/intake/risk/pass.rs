use super::*;
use invictus_providers::http::{Client, Error as Refusal, Request, Response};
use service::number;
use std::sync::Arc;

impl Target {
    fn row(
        &self,
        answer: Result<Value, String>,
        now: i64,
        cfg: &Value,
    ) -> Result<Option<Value>, Error> {
        let transient = answer
            .as_ref()
            .is_err_and(|why| why.starts_with("status 5") || why.starts_with("refused: "));
        if answer.as_ref().err().map(String::as_str) == Some("rate limited") {
            return Ok(None);
        }
        let pool = self.source == Source::Pool;
        let mut row=answer.unwrap_or_else(|reason|{
            if pool{
                let mut v=json!({"lockedLiquidityPct":null,"findings":{"unavailable":reason}});
                if transient{v["findings"]["transient"]=json!(true)}
                v
            }else{
                json!({"verdict":"unknown","buyTaxBps":null,"sellTaxBps":null,"findings":{"checks":[],"unavailable":reason}})
            }
        });
        row["source"] = json!(self.source.name());
        row["checkedAt"] = json!(now);
        if pool {
            row["poolId"] = json!(self.id);
        } else {
            // A stale row may already have exhausted a previous retry cycle.
            let attempts = if transient {
                (self.attempts + 1).min(i32::from(i16::MAX))
            } else {
                0
            };
            let mut retry = None;
            if transient && attempts < number(cfg, "max_attempts")? {
                let base = i64::from(number(&cfg["retry"], "base_ms")?);
                let cap = i64::from(number(&cfg["retry"], "cap_ms")?);
                retry = Some(
                    now.checked_add((base << (attempts - 1)).min(cap))
                        .ok_or(Error::InvalidConfig)?,
                );
            }
            row["tokenId"] = json!(self.id);
            row["attempts"] = json!(attempts);
            row["retryAt"] = json!(retry);
        }
        Ok(Some(row))
    }
}

async fn due(queue: &Intake, source: Source, now: i64, cfg: &Value) -> Result<Vec<Target>, Error> {
    let before = now - i64::from(number(cfg, "max_age_s")?) * 1000;
    let limit = number(cfg, "batch")?;
    let rows: Vec<(String, String, i32, Vec<u8>)> = if source == Source::Pool {
        sqlx::query_as(
            "SELECT p.pool_id::text,c.caip2,0,p.pool_ref::bytea
        FROM market.pools p JOIN network.chains c USING(chain_no)
        LEFT JOIN market.pool_risks r ON r.pool_id=p.pool_id AND r.source=$1
        WHERE p.status IN ('discovered','verified') AND c.caip2=ANY($2::text[])
        AND (r.checked_at IS NULL OR r.checked_at<timestamptz 'epoch'+$3::bigint*interval '1 ms')
        ORDER BY r.checked_at NULLS FIRST,p.pool_id LIMIT $4",
        )
        .bind(source.name())
        .bind(source.chains())
        .bind(before)
        .bind(limit)
        .fetch_all(&queue.pool)
        .await?
    } else {
        sqlx::query_as("SELECT t.token_id::text,c.caip2,coalesce(r.attempts,0)::integer,t.address::bytea
        FROM asset.tokens t JOIN network.chains c USING(chain_no)
        LEFT JOIN asset.risks r ON r.token_id=t.token_id AND r.source=$1
        LEFT JOIN asset.risks o ON o.token_id=t.token_id AND o.source=($5::text::jsonb->>c.caip2)
        WHERE t.address IS NOT NULL AND c.caip2=ANY($2::text[])
        AND ($5::text::jsonb->>c.caip2 IS NULL OR (o.verdict='unknown' AND o.retry_at IS NULL))
        AND (r.checked_at IS NULL OR (r.retry_at IS NULL AND r.checked_at<timestamptz 'epoch'+$3::bigint*interval '1 ms')
        OR r.retry_at<=timestamptz 'epoch'+$6::bigint*interval '1 ms')
        ORDER BY r.checked_at NULLS FIRST,t.token_id LIMIT $4")
        .bind(source.name()).bind(source.chains()).bind(before).bind(limit)
        .bind(source.after().to_string()).bind(now).fetch_all(&queue.pool).await?
    };
    rows.into_iter()
        .map(|(id, chain, attempts, bytes)| Target::new(source, chain, id, attempts, bytes))
        .collect()
}

pub struct Pass<'a> {
    pub env: &'a str,
    pub stop: &'a DrainCancellation,
    pub now: &'a dyn Fn() -> i64,
}

type Reply = Result<Arc<Response>, Refusal>;
impl Pass<'_> {
    fn budget(&self, source: Source, cap: i32, cost: usize) -> Result<Vec<String>, Error> {
        let date = time::OffsetDateTime::from_unix_timestamp((self.now)().div_euclid(1000))
            .map_err(|_| Error::InvalidConfig)?
            .date();
        let month = date.month();
        let year = date.year();
        let mut cmd = vec![
            "EVAL".into(),
            include_str!("spend.lua").into(),
            date.day().to_string(),
        ];
        for day in 1..=date.day() {
            cmd.push(format!(
                "{}:budget:{}:{year:04}-{:02}-{day:02}",
                self.env,
                source.name(),
                month as u8
            ));
        }
        cmd.extend([
            cap.to_string(),
            (month.length(year) - date.day() + 1).to_string(),
            cost.to_string(),
        ]);
        Ok(cmd)
    }

    pub async fn run(
        &self,
        queue: &Intake,
        provider: &str,
        cache: &mut impl Cache,
        client: &Arc<Client>,
    ) -> Result<(), Error> {
        self.run_with(queue, provider, cache, |req| {
            let client = Arc::clone(client);
            async move { client.guarded_fetch(req).await }
        })
        .await
    }

    /// A test can supply a deterministic transport without making any network requests.
    pub async fn run_with<F: Future<Output = Reply> + Send + 'static>(
        &self,
        queue: &Intake,
        provider: &str,
        cache: &mut impl Cache,
        fetch: impl Fn(Request) -> F,
    ) -> Result<(), Error> {
        if self.stop.stop_requested() {
            return Ok(());
        }
        if !matches!(self.env, "local" | "staging" | "production") {
            return Err(Error::InvalidConfig);
        }
        let sources: &[Source] = match provider {
            "geckoterminal" => &[Source::Gecko, Source::Pool],
            "goplus" => &[Source::GoPlus],
            "honeypot" => &[Source::Honeypot],
            _ => return Err(Error::InvalidConfig),
        };
        let settings = service::read_settings(queue).await?;
        let cfg = &settings["worker.provider_refresh"];
        let cap = number(&settings["worker.provider_budget"][provider], "month_cap")?;
        let now = (self.now)();
        let ttl = number(&settings["worker.lease"], "ttl_ms")?;
        let concurrency = number(cfg, "concurrency")? as usize;
        let kind = "provider-refresh";
        let request =
            queue::Request::tick(kind, provider, now, i64::from(number(cfg, "tick_ms")?))?;
        if queue.enqueue(&request).await? {
            sqlx::query("SELECT worker_job.sweep($1,1000)")
                .bind(kind)
                .execute(&queue.pool)
                .await?;
        }
        let Some(job) = queue
            .claim_scope(kind, Some(provider), ttl, self.stop)
            .await?
        else {
            return Ok(());
        };
        let result = async {
            let payload: Value =
                serde_json::from_str(job.payload()).map_err(|_| Error::InvalidConfig)?;
            let tick = payload["tick"].as_i64().ok_or(Error::InvalidConfig)?;
            if !job.matches(&queue::Request::tick(kind, provider, tick, 1)?)
                || payload != json!({"tick":tick,"provider":provider})
            {
                return Err(Error::InvalidConfig);
            }
            'sources: for &source in sources {
                let targets = due(queue, source, (self.now)(), cfg).await?;
                for group in targets.chunks(concurrency) {
                    if self.stop.stop_requested() {
                        return Err(Error::NotReady);
                    }
                    queue.renew(&job).await?;
                    match cache
                        .command(self.budget(source, cap, group.len())?)
                        .await?
                        .as_i64()
                    {
                        Some(0) => break,
                        Some(1) => {}
                        _ => return Err(Error::Storage),
                    }
                    let mut calls = tokio::task::JoinSet::new();
                    for (idx, target) in group.iter().enumerate() {
                        let read = fetch(providers::request(
                            target.url()?,
                            &["application/json"],
                            1 << 20,
                        ));
                        calls.spawn(async move { (idx, read.await) });
                    }
                    let (rows, limited) = service::read_with_lease(queue, &job, &settings, async {
                        let mut rows = Vec::new();
                        let mut limited = false;
                        while let Some(done) = calls.join_next().await {
                            let (idx, answer) = done.map_err(|_| Error::NotReady)?;
                            let target = &group[idx];
                            let reading = match answer {
                                Ok(response) => target.response(response.status, &response.body),
                                Err(error) => Err(format!("refused: {}", error.code())),
                            };
                            if let Some(row) = target.row(reading, (self.now)(), cfg)? {
                                rows.push(row)
                            } else {
                                limited = true
                            }
                        }
                        Ok::<_, Error>((rows, limited))
                    })
                    .await??;
                    if !rows.is_empty() {
                        let statement = if source == Source::Pool {
                            include_str!("pools.sql")
                        } else {
                            include_str!("tokens.sql")
                        };
                        let data =
                            serde_json::to_string(&rows).map_err(|_| Error::InvalidConfig)?;
                        queue
                            .apply_effect(&job, false, async |conn| {
                                sqlx::query(statement).bind(data).execute(conn).await?;
                                Ok(())
                            })
                            .await?;
                    }
                    if limited {
                        break 'sources;
                    }
                }
            }
            queue.complete(&job, async |_| Ok(())).await
        }
        .await;
        service::settle_read(queue, &job, result).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typescript_risks_lock_shares_and_retry_dates() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/risks.json")).unwrap();
        for c in fixture["cases"].as_array().unwrap() {
            let source = match c["provider"].as_str().unwrap() {
                "goplus" => Source::GoPlus,
                "honeypot" => Source::Honeypot,
                _ if c["pool"] == true => Source::Pool,
                _ => Source::Gecko,
            };
            let scope = if source == Source::Pool {
                "pool"
            } else {
                source.name()
            };
            assert_eq!(
                json!({"chains":source.chains(),"after":source.after()}),
                fixture["scopes"][scope]
            );
            let t = Target::new(
                source,
                c["caip2"].as_str().unwrap().into(),
                "9".into(),
                c["attempts"].as_i64().unwrap() as i32,
                alloy_primitives::hex::decode(c["address"].as_str().unwrap()).unwrap(),
            )
            .unwrap();
            assert_eq!(t.url().unwrap(), c["url"]);
            let reply = t.response(
                c["status"].as_u64().unwrap() as u16,
                c["body"].as_str().unwrap().as_bytes(),
            );
            let row = t
                .row(
                    reply,
                    fixture["now"].as_i64().unwrap(),
                    &fixture["settings"],
                )
                .unwrap();
            let actual = json!(row.into_iter().collect::<Vec<_>>());
            if t.attempts == i32::from(i16::MAX) {
                // TypeScript increments beyond asset.risks.attempts (smallint), losing the
                // entire batch. Keep the exhausted token unknown without scheduling a retry.
                assert_eq!(c["rows"][0]["attempts"], 32768);
                assert_eq!(actual[0]["attempts"], i16::MAX);
                assert_eq!(actual[0]["verdict"], "unknown");
                assert_eq!(actual[0]["retryAt"], Value::Null);
            } else {
                assert_eq!(actual, c["rows"], "{}", c["slug"]);
            }
        }
    }
}
