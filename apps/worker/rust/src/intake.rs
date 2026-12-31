//! Transactional outbox intake, fenced execution and bounded queue operations.
use std::{
    num::NonZeroU8,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use sqlx::{PgPool, Postgres, Transaction};

use crate::{Admitted, MAX_BYTES, Refusal, admit};

pub mod alerts;
mod cache;
mod chain;
mod enrich;
mod feeds;
mod history;
#[cfg(feature = "dispatch-executable")]
mod market;
mod portfolio;
pub mod queue;
#[cfg(feature = "dispatch-executable")]
pub mod risk;

// Preserve the public paths used by callers of the individual jobs.
pub use cache::attention;
pub use cache::discover;
#[cfg(feature = "dispatch-executable")]
pub use cache::entropy;
#[cfg(feature = "dispatch-executable")]
pub use cache::refresh;
pub use cache::warm;
pub use chain::fees;
#[cfg(feature = "dispatch-executable")]
use chain::logs;
#[cfg(feature = "dispatch-executable")]
pub use chain::multicall;
#[cfg(feature = "dispatch-executable")]
use enrich::declarations;
pub use enrich::token_facts;
pub use feeds::fx;
#[cfg(feature = "dispatch-executable")]
use feeds::providers;
pub use feeds::sanctions;
pub use history::repair;
pub use history::replay;
#[cfg(feature = "dispatch-executable")]
use portfolio::manager;
pub use portfolio::valuation;
pub use portfolio::wallet;
pub use queue::purge;
pub use queue::service;

/// Cache Redis only. Commands return the decoded string, integer, null or array.
pub trait Cache {
    fn command(
        &mut self,
        args: Vec<String>,
    ) -> impl Future<Output = Result<serde_json::Value, Error>>;
    fn pipeline(
        &mut self,
        calls: Vec<Vec<String>>,
    ) -> impl Future<Output = Result<Vec<serde_json::Value>, Error>>;
}
pub use enrich::{
    DisplayAnswer, DisplayAnswers, EnrichLease, MetadataObservation, StoreObservation,
};
#[cfg(feature = "solana-jupiter-enrich")]
pub use enrich::{
    JupiterRead, OtherSources, PreparedDisplayStatus, SolanaEnrichLease, SolanaJupiterClaim,
    SolanaJupiterOutcome,
};

/// Identifiers from reviewed runtime configuration, never from the outbox.
pub struct Intake {
    pool: PgPool,
    database: String,
    role: String,
    legacy_role: String,
    // Only the service tracks claims, at most one per scope in the current pass.
    claims: Option<std::sync::Mutex<queue::Progress>>,
    #[cfg(feature = "dispatch-executable")]
    strict_dispatch: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Idle,
    Recorded,
    Duplicate,
    Noop,
    Quarantined,
}

// Preserve the pure parser's refusal ordering by replacing only unrecognized
// overlong topics with the impossible empty topic; continue to bound the payload.
const MAX_TOPIC_BYTES: i32 = 32;
macro_rules! source_query {
    ($selection:literal) => {
        concat!(
            "SELECT id, CASE WHEN octet_length(topic)<=$1 THEN topic ELSE '' END,
                     CASE WHEN octet_length(payload::text)<=$2 THEN payload::text END
             FROM system.outbox WHERE dispatched_at IS NULL ",
            $selection
        )
    };
}

const NEXT_SOURCE: &str = source_query!("ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED");
const EXACT_SOURCE: &str = source_query!("AND id=$3 FOR UPDATE");

const MAX_DRAIN: u8 = 32;

/// A one-way stop request to share with the caller supervising a drain.
#[derive(Default)]
pub struct DrainCancellation(
    AtomicBool,
    #[cfg(feature = "dispatch-executable")] tokio::sync::Notify,
);

impl DrainCancellation {
    pub const fn new() -> Self {
        Self(
            AtomicBool::new(false),
            #[cfg(feature = "dispatch-executable")]
            tokio::sync::Notify::const_new(),
        )
    }

    pub fn request_stop(&self) {
        self.0.store(true, Ordering::Release);
        #[cfg(feature = "dispatch-executable")]
        self.1.notify_waiters();
    }

    #[cfg(feature = "dispatch-executable")]
    pub(crate) async fn cancelled(&self) {
        let notified = self.1.notified();
        if !self.stop_requested() {
            notified.await;
        }
    }

    pub(crate) fn stop_requested(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DrainResult {
    pub committed: u8,
    pub stop: DrainStop,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DrainStop {
    /// No pending row was visible at the final check. New rows can arrive immediately.
    Empty,
    /// A pending row remained visible even though this pass could not claim one.
    Retry,
    /// The budget was used. Does not imply more rows remain.
    Budget,
    /// The caller asked the drain to stop before admitting the next source.
    Cancelled,
}

#[derive(Debug, PartialEq)]
pub enum Error {
    InvalidConfig,
    InvalidDrainBudget,
    NotOwner,
    NotReady,
    ReceiptNotRecorded,
    SourceNotAcknowledged,
    Storage,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidConfig => "worker intake configuration is invalid",
            Self::InvalidDrainBudget => "worker intake drain budget is too large",
            Self::NotOwner => "worker intake does not own dispatch",
            Self::NotReady => "worker intake prerequisites are unavailable",
            Self::ReceiptNotRecorded => "worker intake receipt was not recorded",
            Self::SourceNotAcknowledged => "worker intake did not acknowledge the source",
            Self::Storage => "worker intake storage failed",
        })
    }
}
impl std::error::Error for Error {}
impl From<sqlx::Error> for Error {
    fn from(_: sqlx::Error) -> Self {
        Self::Storage
    }
}

impl Intake {
    pub fn new(pool: PgPool, database: &str, role: &str, legacy_role: &str) -> Result<Self, Error> {
        let options = pool.options();
        if [database, role, legacy_role]
            .into_iter()
            .any(|name| name.is_empty() || name.len() > 63 || name.contains('\0'))
            || role == legacy_role
            || options.get_max_connections() > 8
            || options.get_acquire_timeout() > Duration::from_secs(3)
        {
            return Err(Error::InvalidConfig);
        }
        Ok(Self {
            pool,
            database: database.into(),
            role: role.into(),
            legacy_role: legacy_role.into(),
            claims: None,
            #[cfg(feature = "dispatch-executable")]
            strict_dispatch: false,
        })
    }

    #[cfg(feature = "dispatch-executable")]
    pub(crate) fn with_strict_dispatch(mut self) -> Self {
        self.strict_dispatch = true;
        self
    }

    /// Check startup prerequisites without claiming rows or running a consumer.
    ///
    /// This point-in-time probe does not replace the locked ownership check during intake.
    pub async fn check_readiness(&self) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::raw_sql("SET TRANSACTION READ ONLY")
            .execute(&mut *tx)
            .await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, false).await?;
        let admitted: bool = sqlx::query_scalar(READINESS_PRIVILEGES)
            .fetch_one(&mut *tx)
            .await?;
        tx.rollback().await?;
        if admitted {
            Ok(())
        } else {
            Err(Error::NotReady)
        }
    }

    async fn require_owner(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        lock: bool,
    ) -> Result<(), Error> {
        let query = if lock { OWNER_LOCKED } else { OWNER_READ_ONLY };
        let owns_dispatch: Option<bool> = sqlx::query_scalar(query)
            .bind(&self.database)
            .bind(&self.role)
            .bind(&self.legacy_role)
            .fetch_optional(&mut **tx)
            .await?;
        if owns_dispatch != Some(true) {
            return Err(Error::NotOwner);
        }
        #[cfg(feature = "dispatch-executable")]
        if self.strict_dispatch
            && !sqlx::query_scalar::<_, bool>(include_str!("dispatch_role.sql"))
                .fetch_one(&mut **tx)
                .await?
        {
            return Err(Error::NotReady);
        }
        Ok(())
    }

    /// Records at most `budget` durable receipts without executing any jobs.
    ///
    /// Each source has its own transaction and fresh ownership fence. If a later
    /// transaction fails, earlier commits remain durable and are not replayed.
    pub async fn drain(&self, budget: NonZeroU8) -> Result<DrainResult, Error> {
        run_drain(budget, None, || self.drain_step()).await
    }

    /// Stop cooperatively before starting another source transaction.
    ///
    /// A step admitted just before the stop signal can still finish. Its commit
    /// remains in the count; this does not interrupt a transaction in flight.
    pub async fn drain_until(
        &self,
        budget: NonZeroU8,
        cancellation: &DrainCancellation,
    ) -> Result<DrainResult, Error> {
        run_drain(budget, Some(cancellation), || self.drain_step()).await
    }

    async fn drain_step(&self) -> Result<DrainStep, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let source: Option<(i64, String, Option<String>)> = sqlx::query_as(NEXT_SOURCE)
            .bind(MAX_TOPIC_BYTES)
            .bind(MAX_BYTES as i32)
            .fetch_optional(&mut *tx)
            .await?;
        let Some((id, topic, raw)) = source else {
            let pending: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM system.outbox WHERE dispatched_at IS NULL)",
            )
            .fetch_one(&mut *tx)
            .await?;
            tx.rollback().await?;
            return Ok(if pending {
                DrainStep::Pending
            } else {
                DrainStep::Empty
            });
        };
        record_and_acknowledge(&mut tx, id, &topic, raw.as_deref()).await?;
        tx.commit().await?;
        Ok(DrainStep::Committed)
    }

    pub async fn dispatch_one(&self, id: i64) -> Result<Outcome, Error> {
        let mut tx = self.pool.begin().await?;
        let result = self.dispatch_locked(&mut tx, id).await;
        match result {
            Ok(outcome) if outcome != Outcome::Idle => {
                tx.commit().await?;
                Ok(outcome)
            }
            result => {
                tx.rollback().await?;
                result
            }
        }
    }

    async fn dispatch_locked(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        id: i64,
    ) -> Result<Outcome, Error> {
        set_transaction_limits(tx).await?;
        self.require_owner(tx, true).await?;

        let input: Option<(i64, String, Option<String>)> = sqlx::query_as(EXACT_SOURCE)
            .bind(MAX_TOPIC_BYTES)
            .bind(MAX_BYTES as i32)
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?;
        let Some((id, topic, raw)) = input else {
            return Ok(Outcome::Idle);
        };
        record_and_acknowledge(tx, id, &topic, raw.as_deref()).await
    }
}

enum DrainStep {
    Empty,
    Pending,
    Committed,
}

async fn run_drain<F>(
    budget: NonZeroU8,
    cancellation: Option<&DrainCancellation>,
    mut step: impl FnMut() -> F,
) -> Result<DrainResult, Error>
where
    F: Future<Output = Result<DrainStep, Error>>,
{
    if budget.get() > MAX_DRAIN {
        return Err(Error::InvalidDrainBudget);
    }
    for committed in 0..budget.get() {
        if cancellation.is_some_and(DrainCancellation::stop_requested) {
            return Ok(DrainResult {
                committed,
                stop: DrainStop::Cancelled,
            });
        }
        let stop = match step().await? {
            DrainStep::Committed => continue,
            DrainStep::Empty => DrainStop::Empty,
            DrainStep::Pending => DrainStop::Retry,
        };
        return Ok(DrainResult { committed, stop });
    }
    Ok(DrainResult {
        committed: budget.get(),
        stop: DrainStop::Budget,
    })
}

enum ReceiptWitness {
    Job {
        kind: &'static str,
        key: String,
        source_id: i64,
        payload: String,
        exact_state: Option<(String, Option<String>)>,
    },
    Rejected {
        source_id: i64,
        code: &'static str,
    },
}

impl ReceiptWitness {
    async fn confirm(&self, tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
        let present: bool = match self {
            Self::Job {
                kind,
                key,
                source_id,
                payload,
                exact_state,
            } => {
                let state = exact_state.as_ref().map(|(state, _)| state.as_str());
                let code = exact_state.as_ref().and_then(|(_, code)| code.as_deref());
                sqlx::query_scalar(
                    "SELECT EXISTS (
                         SELECT 1 FROM worker_job.jobs
                         WHERE kind=$1 AND key=$2 AND outbox_id=$3 AND payload=$4
                           AND ($5::text IS NULL OR
                               (state=$5 AND terminal_code IS NOT DISTINCT FROM $6::text)))",
                )
                .bind(*kind)
                .bind(key.as_str())
                .bind(*source_id)
                .bind(payload.as_str())
                .bind(state)
                .bind(code)
                .fetch_one(&mut **tx)
                .await?
            }
            Self::Rejected { source_id, code } => sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM worker_job.rejected WHERE outbox_id=$1 AND code=$2)",
            )
            .bind(*source_id)
            .bind(*code)
            .fetch_one(&mut **tx)
            .await?,
        };
        if present {
            Ok(())
        } else {
            Err(Error::ReceiptNotRecorded)
        }
    }
}

async fn record_and_acknowledge(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    topic: &str,
    raw: Option<&str>,
) -> Result<Outcome, Error> {
    let (outcome, receipt) = match admit(topic, raw) {
        Ok(event) => record_job(tx, id, topic, event, raw).await?,
        Err(reason) => record_rejection(tx, id, reason).await?,
    };
    let marked: Option<bool> = sqlx::query_scalar(
        "UPDATE system.outbox SET dispatched_at=clock_timestamp()
         WHERE id=$1 AND dispatched_at IS NULL
         RETURNING id=$1 AND dispatched_at IS NOT NULL",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    if marked != Some(true) {
        return Err(Error::SourceNotAcknowledged);
    }
    let present: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM system.outbox
                        WHERE id=$1 AND dispatched_at IS NOT NULL)",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    if !present {
        return Err(Error::SourceNotAcknowledged);
    }
    receipt.confirm(tx).await?;
    Ok(outcome)
}

async fn set_transaction_limits(tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
    sqlx::raw_sql(
        "SET LOCAL search_path=pg_catalog,pg_temp; SET LOCAL row_security=off;
         SET LOCAL statement_timeout='1800ms'; SET LOCAL lock_timeout='900ms';
         SET LOCAL idle_in_transaction_session_timeout='2400ms';",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

macro_rules! owner_query {
    ($locking:literal) => {
        concat!(
            "SELECT current_database()=$1 AND current_user=$2 AND session_user=$2
                 AND owner='rust'
                 AND NOT has_column_privilege($3,'system.outbox','dispatched_at','UPDATE')
                 AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user
                             AND NOT (rolsuper OR rolbypassrls OR rolcreaterole))
             FROM worker_job.control WHERE singleton ",
            $locking
        )
    };
}
const OWNER_LOCKED: &str = owner_query!("FOR SHARE");
const OWNER_READ_ONLY: &str = owner_query!("");

const READINESS_PRIVILEGES: &str = include_str!("readiness.sql");

async fn record_job(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    topic: &str,
    event: Admitted,
    raw: Option<&str>,
) -> Result<(Outcome, ReceiptWitness), Error> {
    let (kind, key, state, code, outcome) = match &event {
        Admitted::Token(key) => ("enrich", key, "queued", None, Outcome::Recorded),
        Admitted::PoolNoop(key) => (
            "enrich",
            key,
            "done",
            Some("intentional_noop"),
            Outcome::Noop,
        ),
        Admitted::Wallet(key) => ("wallet-backfill", key, "queued", None, Outcome::Recorded),
    };
    let inserted: Option<bool> = sqlx::query_scalar(
        "INSERT INTO worker_job.jobs(kind,key,outbox_id,payload,state,terminal_code,finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $5='done' THEN clock_timestamp() END) ON CONFLICT(kind,key) DO NOTHING
         RETURNING kind=$1 AND key=$2 AND outbox_id=$3 AND payload=$4
                   AND state=$5 AND terminal_code IS NOT DISTINCT FROM $6",
    )
    .bind(kind)
    .bind(key)
    .bind(id)
    .bind(raw)
    .bind(state)
    .bind(code)
    .fetch_optional(&mut **tx)
    .await?;
    if inserted == Some(false) {
        return Err(Error::ReceiptNotRecorded);
    }
    // ON CONFLICT and a suppressed insert both yield zero rows. Require a
    // durable, classifiable receipt, not simply a successful SQL command.
    let persisted: Option<(i64, String, String, Option<String>)> = sqlx::query_as(
        "SELECT outbox_id,payload,state,terminal_code FROM worker_job.jobs WHERE kind=$1 AND key=$2",
    )
    .bind(kind)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;
    match (inserted, persisted) {
        (Some(true), Some((found, payload, found_state, found_code)))
            if found == id
                && raw == Some(payload.as_str())
                && found_state == state
                && found_code.as_deref() == code =>
        {
            Ok((
                outcome,
                ReceiptWitness::Job {
                    kind,
                    key: key.to_owned(),
                    source_id: found,
                    payload,
                    exact_state: Some((found_state, found_code)),
                },
            ))
        }
        (None, Some((found, payload, found_state, found_code)))
            if found != id
                && admit(topic, Some(&payload)).as_ref() == Ok(&event)
                && (outcome != Outcome::Noop
                    || (found_state == state && found_code.as_deref() == code)) =>
        {
            Ok((
                Outcome::Duplicate,
                ReceiptWitness::Job {
                    kind,
                    key: key.to_owned(),
                    source_id: found,
                    payload,
                    exact_state: (outcome == Outcome::Noop).then_some((found_state, found_code)),
                },
            ))
        }
        _ => Err(Error::ReceiptNotRecorded),
    }
}

async fn record_rejection(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    reason: Refusal,
) -> Result<(Outcome, ReceiptWitness), Error> {
    sqlx::query(
        "INSERT INTO worker_job.rejected(outbox_id,code) VALUES ($1,$2)
         ON CONFLICT(outbox_id) DO NOTHING",
    )
    .bind(id)
    .bind(reason.code())
    .execute(&mut **tx)
    .await?;
    let recorded: Option<String> =
        sqlx::query_scalar("SELECT code FROM worker_job.rejected WHERE outbox_id=$1")
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?;
    if recorded.as_deref() != Some(reason.code()) {
        return Err(Error::ReceiptNotRecorded);
    }
    Ok((
        Outcome::Quarantined,
        ReceiptWitness::Rejected {
            source_id: id,
            code: reason.code(),
        },
    ))
}

#[cfg(test)]
mod drain_tests {
    use super::*;
    use std::future::ready;

    fn budget(n: u8) -> NonZeroU8 {
        NonZeroU8::new(n).unwrap()
    }

    #[tokio::test]
    async fn pre_cancel_never_admits_a_source_and_does_not_mask_an_invalid_budget() {
        let cancellation = DrainCancellation::new();
        cancellation.request_stop();
        let mut admissions = 0;
        let mut step = || {
            admissions += 1;
            ready(Ok(DrainStep::Committed))
        };
        assert!(matches!(
            run_drain(budget(33), Some(&cancellation), &mut step).await,
            Err(Error::InvalidDrainBudget),
        ));
        assert_eq!(
            run_drain(budget(2), Some(&cancellation), &mut step)
                .await
                .unwrap(),
            DrainResult {
                committed: 0,
                stop: DrainStop::Cancelled
            },
        );
        assert_eq!(admissions, 0);
    }

    #[tokio::test]
    async fn in_flight_result_counts_once_and_stop_precedes_another_admission() {
        let cancellation = DrainCancellation::default();
        let mut admissions = 0;
        let result = run_drain(budget(3), Some(&cancellation), || {
            admissions += 1;
            async {
                cancellation.request_stop();
                Ok(DrainStep::Committed)
            }
        })
        .await
        .unwrap();
        assert_eq!(admissions, 1);
        assert_eq!(
            result,
            DrainResult {
                committed: 1,
                stop: DrainStop::Cancelled
            }
        );
    }

    #[tokio::test]
    async fn no_stop_preserves_budget_and_pending_reporting() {
        assert_eq!(
            run_drain(budget(2), None, || ready(Ok(DrainStep::Committed)))
                .await
                .unwrap(),
            DrainResult {
                committed: 2,
                stop: DrainStop::Budget
            },
        );
        assert_eq!(
            run_drain(budget(2), None, || ready(Ok(DrainStep::Pending)))
                .await
                .unwrap(),
            DrainResult {
                committed: 0,
                stop: DrainStop::Retry
            },
        );
    }
}
