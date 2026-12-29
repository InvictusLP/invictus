//! A periodic job is identified by kind, scope and the start of the period in milliseconds.
//! The clock and cadence come from the caller. No scheduler writes to Redis.
use super::*;
use serde_json::{Value, json};
use sqlx::PgConnection;

pub mod purge;
pub mod service;

#[derive(Debug, PartialEq)]
pub struct Request {
    kind: &'static str,
    key: String,
    payload: String,
    tick: Option<(String, i64)>,
}

impl Request {
    pub fn tick(
        kind: &'static str,
        scope: &str,
        now_ms: i64,
        every_ms: i64,
    ) -> Result<Self, Error> {
        if !(0..=9_007_199_254_740_991).contains(&now_ms) || every_ms <= 0 {
            return Err(Error::InvalidConfig);
        }
        let period = now_ms - now_ms % every_ms;
        let payload = match kind {
            "refresh" | "token-metadata" | "pool-fee" | "attention-trim" | "discover"
                if crate::outbox::caip2(scope).is_some() =>
            {
                json!({"chain":scope,"tick":period})
            }
            "provider-refresh" if matches!(scope, "goplus" | "geckoterminal" | "honeypot") => {
                json!({"provider":scope,"tick":period})
            }
            "anti-entropy" if matches!(scope, "warm" | "cooling") => {
                json!({"level":scope,"tick":period})
            }
            _ if !scope.is_empty() => return Err(Error::InvalidConfig),
            "fx" => json!({"hour":period}),
            "sanctions" | "idempotency-purge" => json!({"day":period}),
            "outbox-dispatch" => json!({}),
            "alert-range" | "alert-account" | "alert-digest" | "position-valuation" | "warm-up" => {
                json!({"tick":period})
            }
            _ => return Err(Error::InvalidConfig),
        };
        let key = if scope.is_empty() {
            period.to_string()
        } else {
            format!("{scope}:{period}")
        };
        Ok(Self {
            kind,
            key,
            payload: payload.to_string(),
            tick: Some((scope.into(), period)),
        })
    }

    pub(super) fn history_row(&self) -> Value {
        json!({"key":self.key,"payload":self.payload})
    }

    pub fn pool(pool: Value, repair: Option<(i64, i64)>) -> Result<Self, Error> {
        let mut key = crate::outbox::pool_key(&pool).ok_or(Error::InvalidConfig)?;
        let (kind, payload) = match repair {
            None => ("pool-history", json!({"pool":pool})),
            Some((from, to))
                if from >= 0
                    && from < to
                    && to <= 9_007_199_254_740_991
                    && from % 86400 == 0
                    && to % 86400 == 0 =>
            {
                key.push_str(&format!(":{from}:{to}"));
                ("candle-repair", json!({"pool":pool,"from":from,"to":to}))
            }
            _ => return Err(Error::InvalidConfig),
        };
        Ok(Self {
            kind,
            key,
            payload: payload.to_string(),
            tick: None,
        })
    }
}

pub struct Job {
    kind: String,
    key: String,
    payload: String,
    owner: String,
    fence: i64,
    ttl_ms: i32,
}

impl Job {
    /// Never revive an expired claim. Called between pages on the connection holding the job row.
    pub(super) async fn renew_on(&self, conn: &mut PgConnection) -> Result<(), Error> {
        let renewed = sqlx::query(
            "UPDATE worker_job.jobs SET lease_until=clock_timestamp()+$6::integer*interval '1 ms'
           WHERE kind=$1 AND key=$2 AND lease_owner=$3::text::uuid AND fence=$4 AND payload=$5
             AND state='leased' AND lease_until>clock_timestamp()",
        )
        .bind(&self.kind)
        .bind(&self.key)
        .bind(&self.owner)
        .bind(self.fence)
        .bind(&self.payload)
        .bind(self.ttl_ms)
        .execute(conn)
        .await?;
        if renewed.rows_affected() != 1 {
            return Err(Error::ReceiptNotRecorded);
        }
        Ok(())
    }

    pub(super) fn check_tick(
        &self,
        expected: &'static str,
        now_ms: i64,
        batch: i32,
    ) -> Result<(), Error> {
        let max_batch = if expected == "idempotency-purge" {
            100_000
        } else {
            5_000
        };
        if !(1..=max_batch).contains(&batch) || !(0..=253402300799999).contains(&now_ms) {
            return Err(Error::InvalidConfig);
        }
        let tick = self.key.parse().map_err(|_| Error::InvalidConfig)?;
        let request = Request::tick(expected, "", tick, 1)?;
        if !self.matches(&request) || self.payload != request.payload {
            return Err(Error::InvalidConfig);
        }
        Ok(())
    }

    pub(super) fn key(&self) -> &str {
        &self.key
    }

    pub(super) fn matches(&self, request: &Request) -> bool {
        self.kind == request.kind && self.key == request.key
    }

    pub(super) fn chain(&self, expected: &str) -> Result<String, Error> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Tick {
            chain: String,
            tick: i64,
        }
        let tick: Tick = serde_json::from_str(&self.payload).map_err(|_| Error::InvalidConfig)?;
        if self.kind != expected
            || self.key != format!("{}:{}", tick.chain, tick.tick)
            || crate::outbox::caip2(&tick.chain).is_none()
            || !(0..=9_007_199_254_740_991).contains(&tick.tick)
        {
            return Err(Error::InvalidConfig);
        }
        Ok(tick.chain)
    }

    pub(super) fn owner(&self) -> &str {
        &self.owner
    }
    pub fn payload(&self) -> &str {
        &self.payload
    }
    pub fn kind(&self) -> &str {
        &self.kind
    }
}

#[derive(Clone, Copy)]
pub enum Failure {
    Provider,
    Storage,
    Timeout,
    InvalidPayload,
    DeferRepair(std::num::NonZeroU16),
}

#[derive(Default)]
pub(super) struct Progress {
    pub advanced: bool,
    pub leases: Vec<Value>,
}

impl Intake {
    // Track before COMMIT so cancellation while awaiting its response is covered too.
    // Parking expired or malformed work also advances the queue, without taking a lease.
    pub(super) fn track_claim(
        &self,
        kind: &str,
        lease: Option<(&str, &str, i64)>,
    ) -> Result<(), Error> {
        if let Some(claims) = &self.claims {
            let mut progress = claims.lock().map_err(|_| Error::Storage)?;
            progress.advanced = true;
            if let Some((key, owner, fence)) = lease {
                progress
                    .leases
                    .push(json!({"kind":kind,"key":key,"owner":owner,"fence":fence}));
            }
        }
        Ok(())
    }

    /// Duplicate requests must describe the same work. A suppressed insert is not an acknowledgement.
    pub async fn enqueue(&self, request: &Request) -> Result<bool, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        if let Some((scope, period)) = &request.tick {
            let advanced = sqlx::query(
                "INSERT INTO worker_job.periods(kind,scope,last_period) VALUES ($1,$2,$3)
                 ON CONFLICT(kind,scope) DO UPDATE SET last_period=excluded.last_period
                 WHERE worker_job.periods.last_period < excluded.last_period",
            )
            .bind(request.kind)
            .bind(scope)
            .bind(period)
            .execute(&mut *tx)
            .await?;
            if advanced.rows_affected() == 0 {
                tx.rollback().await?;
                return Ok(false);
            }
        }
        let inserted = sqlx::query(
            "INSERT INTO worker_job.jobs(kind,key,payload) VALUES($1,$2,$3)
             ON CONFLICT(kind,key) DO NOTHING",
        )
        .bind(request.kind)
        .bind(&request.key)
        .bind(&request.payload)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        let recorded: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM worker_job.jobs
            WHERE kind=$1 AND key=$2 AND payload=$3 AND outbox_id IS NULL FOR SHARE)",
        )
        .bind(request.kind)
        .bind(&request.key)
        .bind(&request.payload)
        .fetch_one(&mut *tx)
        .await?;
        if !recorded {
            return Err(Error::ReceiptNotRecorded);
        }
        tx.commit().await?;
        Ok(inserted == 1)
    }

    /// Enrichment uses its existing chain-specific claims. A crashed final attempt is retained for inspection.
    pub async fn claim(
        &self,
        kind: &str,
        ttl_ms: i32,
        stop: &DrainCancellation,
    ) -> Result<Option<Job>, Error> {
        self.claim_scope(kind, None, ttl_ms, stop).await
    }

    pub(super) async fn claim_scope(
        &self,
        kind: &str,
        chain: Option<&str>,
        ttl_ms: i32,
        stop: &DrainCancellation,
    ) -> Result<Option<Job>, Error> {
        if matches!(kind, "enrich" | "operation-status") || ttl_ms <= 0 {
            return Err(Error::InvalidConfig);
        }
        if stop.stop_requested() {
            return Ok(None);
        }
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        if kind == "provider-refresh" {
            // One scope can span several tick periods. Serialize admission, then rely
            // on the job fence through the network read instead of holding a transaction.
            let scope = chain.ok_or(Error::InvalidConfig)?;
            sqlx::query(
                "SELECT pg_advisory_xact_lock(hashtextextended('provider-refresh:'||$1,0))",
            )
            .bind(scope)
            .execute(&mut *tx)
            .await?;
            let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM worker_job.jobs WHERE kind='provider-refresh' AND starts_with(key,$1||':') AND state='leased' AND lease_until>clock_timestamp())")
                .bind(scope).fetch_one(&mut *tx).await?;
            if active {
                tx.rollback().await?;
                return Ok(None);
            }
        }
        let row: Option<(String, String, Option<String>, i64, String)> =
            sqlx::query_as(include_str!("claim.sql"))
                .bind(kind)
                .bind(ttl_ms)
                .bind(chain)
                .fetch_optional(&mut *tx)
                .await?;
        if stop.stop_requested() {
            tx.rollback().await?;
            return Ok(None);
        }
        if let Some((key, _, owner, fence, _)) = &row {
            self.track_claim(kind, owner.as_deref().map(|o| (key.as_str(), o, *fence)))?;
        }
        tx.commit().await?;
        match row {
            Some((key, payload, Some(owner), fence, state)) if state == "leased" => Ok(Some(Job {
                kind: kind.to_owned(),
                key,
                payload,
                owner,
                fence,
                ttl_ms,
            })),
            Some((_, _, None, _, state)) if state == "dead" => Ok(None),
            None => Ok(None),
            _ => Err(Error::ReceiptNotRecorded),
        }
    }

    /// Heartbeat between external reads, before the short transaction that stores their results.
    pub async fn renew(&self, job: &Job) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        job.renew_on(&mut tx).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Fetch provider data before entering this transaction. Dropping the future rolls back both effect and receipt.
    pub async fn complete<T>(
        &self,
        job: &Job,
        effect: impl AsyncFnOnce(&mut PgConnection) -> Result<T, Error>,
    ) -> Result<T, Error> {
        self.apply_effect(job, true, effect).await
    }

    pub(super) async fn apply_effect<T>(
        &self,
        job: &Job,
        terminal: bool,
        effect: impl AsyncFnOnce(&mut PgConnection) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let live: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM worker_job.jobs
          WHERE kind=$1 AND key=$2 AND lease_owner=$3::text::uuid AND fence=$4 AND payload=$5
            AND state='leased' AND lease_until>clock_timestamp() FOR UPDATE)",
        )
        .bind(&job.kind)
        .bind(&job.key)
        .bind(&job.owner)
        .bind(job.fence)
        .bind(&job.payload)
        .fetch_one(&mut *tx)
        .await?;
        if !live {
            return Err(Error::ReceiptNotRecorded);
        }
        // Portfolio and alert tables enforce worker policies even for the owner. Keep
        // row security on for domain writes and retain the queue's fail-closed check.
        sqlx::query("SET LOCAL row_security=on")
            .execute(&mut *tx)
            .await?;
        let output = effect(&mut tx).await?;
        sqlx::query("SET LOCAL row_security=off")
            .execute(&mut *tx)
            .await?;
        if !terminal {
            sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
                .execute(&mut *tx)
                .await?;
            let current: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT FROM worker_job.jobs
                WHERE kind=$1 AND key=$2 AND lease_owner=$3::text::uuid AND fence=$4 AND payload=$5
                AND state='leased' AND lease_until>clock_timestamp())",
            )
            .bind(&job.kind)
            .bind(&job.key)
            .bind(&job.owner)
            .bind(job.fence)
            .bind(&job.payload)
            .fetch_one(&mut *tx)
            .await?;
            if !current {
                return Err(Error::ReceiptNotRecorded);
            }
            tx.commit().await?;
            return Ok(output);
        }
        let done = sqlx::query(
            "UPDATE worker_job.jobs SET state='done',lease_until=NULL,
           lease_owner=NULL,finished_at=clock_timestamp()
           WHERE kind=$1 AND key=$2 AND lease_owner=$3::text::uuid AND fence=$4 AND payload=$5
             AND state='leased' AND lease_until>clock_timestamp()",
        )
        .bind(&job.kind)
        .bind(&job.key)
        .bind(&job.owner)
        .bind(job.fence)
        .bind(&job.payload)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if done != 1 {
            return Err(Error::ReceiptNotRecorded);
        }
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        let witnessed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM worker_job.jobs
            WHERE kind=$1 AND key=$2 AND fence=$3 AND payload=$4 AND state='done')",
        )
        .bind(&job.kind)
        .bind(&job.key)
        .bind(job.fence)
        .bind(&job.payload)
        .fetch_one(&mut *tx)
        .await?;
        if !witnessed {
            return Err(Error::ReceiptNotRecorded);
        }
        tx.commit().await?;
        Ok(output)
    }

    pub async fn fail(&self, job: &Job, failure: Failure) -> Result<(), Error> {
        let (category, defer) = match failure {
            Failure::Provider => (Some("provider_failure"), 0),
            Failure::Storage => (Some("storage"), 0),
            Failure::Timeout => (Some("timeout"), 0),
            Failure::InvalidPayload => (Some("invalid_payload"), 0),
            Failure::DeferRepair(delay) if job.kind == "candle-repair" && delay.get() <= 3600 => {
                (None, i32::from(delay.get()))
            }
            _ => return Err(Error::InvalidConfig),
        };
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let result = sqlx::query("UPDATE worker_job.jobs SET lease_until=NULL,lease_owner=NULL,
           attempts=attempts-CASE WHEN $6>0 THEN 1 ELSE 0 END,last_error=$5,
           due_at=clock_timestamp()+make_interval(secs=>CASE WHEN $6>0 THEN $6 ELSE 1 << (attempts-1) END),
           state=CASE WHEN $6=0 AND (attempts=max_attempts OR $5='invalid_payload') THEN 'dead' ELSE 'queued' END,
           terminal_code=CASE WHEN $6=0 AND (attempts=max_attempts OR $5='invalid_payload') THEN $5 END,
           finished_at=CASE WHEN $6=0 AND (attempts=max_attempts OR $5='invalid_payload') THEN clock_timestamp() END
           WHERE kind=$1 AND key=$2 AND lease_owner=$3::text::uuid AND fence=$4
             AND state='leased' AND lease_until>clock_timestamp()")
            .bind(&job.kind).bind(&job.key).bind(&job.owner).bind(job.fence).bind(category).bind(defer)
            .execute(&mut *tx).await?;
        if result.rows_affected() != 1 {
            return Err(Error::ReceiptNotRecorded);
        }
        tx.commit().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn period_key_separates_scopes_and_rolls_at_boundary() {
        let tick = |chain, now| Request::tick("refresh", chain, now, 1000).unwrap();
        assert_eq!(tick("eip155:1", 1000), tick("eip155:1", 1999));
        assert_ne!(tick("eip155:1", 1000), tick("eip155:1", 2000));
        assert_ne!(tick("eip155:1", 1000), tick("eip155:56", 1000));
        assert!(Request::tick("enrich", "", 1, 1).is_err());
        assert!(Request::tick("refresh", "", 1, 1).is_err());
        assert!(Request::tick("fx", "", 1, 0).is_err());
    }
}
