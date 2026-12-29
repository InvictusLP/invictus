use serde::Deserialize;
use serde_json::Value;

use super::*;

#[cfg(feature = "dispatch-executable")]
pub(super) mod declarations;
pub mod token_facts;

mod display;
pub use display::{DisplayAnswer, DisplayAnswers};
mod final_expiry;
use final_expiry::{FINAL_PASS_LIMIT, FinalLeaseLane, park_final_leases, witness_final_leases};

#[cfg(feature = "solana-jupiter-enrich")]
mod solana_jupiter;
#[cfg(feature = "solana-jupiter-enrich")]
pub use solana_jupiter::{
    JupiterRead, OtherSources, PreparedDisplayStatus, SolanaEnrichLease, SolanaJupiterClaim,
    SolanaJupiterOutcome,
};

const LEASE_SECONDS: i64 = 45;
const EVM_CANDIDATES: &str = "
SELECT j.key,j.outbox_id,j.attempts,j.payload,j.state,j.due_at::text,j.lease_until::text
FROM worker_job.jobs j
CROSS JOIN LATERAL (SELECT CASE WHEN payload IS JSON OBJECT THEN payload::jsonb END AS event) parsed
WHERE kind='enrich' AND attempts<5
  AND event->>'type'='token.discovered'
  AND event->>'chain' ~ '^eip155:(0|[1-9][0-9]{0,18})$'
  AND event->>'token' ~ '^0x[0-9a-fA-F]{40}$'
  AND event->>'token'<>('0x'||repeat('0',40))
  AND ((state='queued' AND due_at<=clock_timestamp())
    OR (state='leased' AND lease_until<=clock_timestamp()))
ORDER BY CASE WHEN state='leased' THEN lease_until ELSE due_at END, outbox_id
LIMIT $1 FOR UPDATE OF j SKIP LOCKED";

const FIND_ACTIVE: &str = "
SELECT EXISTS (SELECT 1 FROM worker_job.jobs
    WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
      AND payload=$4 AND state='leased' AND lease_until>clock_timestamp()
      AND lease_owner=$5::text::uuid AND fence=$6 FOR UPDATE)";

#[derive(Debug, Deserialize)]
struct Token {
    chain: String,
    token: String,
}

#[derive(Debug)]
pub struct EnrichLease {
    key: String,
    source_id: i64,
    attempt: i32,
    owner: String,
    fence: i64,
    payload: String,
    token: Token,
}
impl EnrichLease {
    pub fn caip2(&self) -> &str {
        &self.token.chain
    }
    pub fn address(&self) -> &str {
        &self.token.token
    }
}

pub struct MetadataObservation {
    pub source: String,
    pub observed_at: i64,
    pub extra: Value,
}

#[derive(Debug, Eq, PartialEq)]
pub enum StoreObservation {
    Stored,
    Superseded,
    Unavailable,
    RetryScheduled,
    Exhausted,
    LeaseLost,
}

type CandidateRow = (String, i64, i32, String, String, String, Option<String>);

struct Candidate {
    key: String,
    source_id: i64,
    attempts: i32,
    payload: String,
    state: String,
    due: String,
    lease_until: Option<String>,
}

impl From<CandidateRow> for Candidate {
    fn from((key, source_id, attempts, payload, state, due, lease_until): CandidateRow) -> Self {
        Self {
            key,
            source_id,
            attempts,
            payload,
            state,
            due,
            lease_until,
        }
    }
}

impl Candidate {
    fn evm_token(&self) -> Option<Token> {
        if admit("token.discovered", Some(&self.payload)) != Ok(Admitted::Token(self.key.clone())) {
            return None;
        }
        let token = serde_json::from_str::<Token>(&self.payload).ok()?;
        evm_hex(&token)?;
        Some(token)
    }

    async fn park(&self, tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
        let changed: Option<bool> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='dead', lease_until=NULL,lease_owner=NULL,finished_at=clock_timestamp(),
              last_error='invalid_payload',terminal_code='corrupt_job'
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state=$5 AND due_at::text=$6 AND lease_until::text IS NOT DISTINCT FROM $7
               AND ((state='queued' AND due_at<=clock_timestamp())
                 OR (state='leased' AND lease_until<=clock_timestamp()))
             RETURNING key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4 AND due_at::text=$6
               AND state='dead' AND lease_until IS NULL AND terminal_code='corrupt_job'",
        )
        .bind(&self.key)
        .bind(self.source_id)
        .bind(self.attempts)
        .bind(&self.payload)
        .bind(&self.state)
        .bind(&self.due)
        .bind(self.lease_until.as_deref())
        .fetch_optional(&mut **tx)
        .await?;
        if changed == Some(true) {
            Ok(())
        } else {
            Err(Error::ReceiptNotRecorded)
        }
    }

    async fn witness_parked(&self, tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM worker_job.jobs
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND due_at::text=$5 AND state='dead' AND lease_until IS NULL
               AND terminal_code='corrupt_job')",
        )
        .bind(&self.key)
        .bind(self.source_id)
        .bind(self.attempts)
        .bind(&self.payload)
        .bind(&self.due)
        .fetch_one(&mut **tx)
        .await?;
        if exists {
            Ok(())
        } else {
            Err(Error::ReceiptNotRecorded)
        }
    }

    async fn lease(
        self,
        tx: &mut Transaction<'_, Postgres>,
        token: Token,
    ) -> Result<(EnrichLease, String, String), Error> {
        let attempt = self.attempts + 1;
        let confirmed: Option<(String, i64, Option<String>)> = sqlx::query_as(
            "UPDATE worker_job.jobs SET state='leased',attempts=$8,terminal_code=NULL,
               lease_owner=gen_random_uuid(),fence=fence+1,
               last_error=CASE WHEN state='leased' THEN 'lease_expired' ELSE last_error END,
               lease_until=clock_timestamp()+make_interval(secs=>$9::bigint::double precision)
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state=$5 AND due_at::text=$6 AND lease_until::text IS NOT DISTINCT FROM $7
               AND ((state='queued' AND due_at<=clock_timestamp())
                 OR (state='leased' AND lease_until<=clock_timestamp()))
             RETURNING lease_owner::text,fence,CASE WHEN key=$1 AND outbox_id=$2 AND attempts=$8 AND payload=$4
               AND due_at::text=$6 AND state='leased' AND terminal_code IS NULL
               AND lease_until>clock_timestamp() THEN lease_until::text END",
        )
        .bind(&self.key)
        .bind(self.source_id)
        .bind(self.attempts)
        .bind(&self.payload)
        .bind(&self.state)
        .bind(&self.due)
        .bind(self.lease_until.as_deref())
        .bind(attempt)
        .bind(LEASE_SECONDS)
        .fetch_optional(&mut **tx)
        .await?;
        let (owner, fence, expires) = confirmed.ok_or(Error::ReceiptNotRecorded)?;
        let confirmed = expires.ok_or(Error::ReceiptNotRecorded)?;
        Ok((
            EnrichLease {
                key: self.key,
                source_id: self.source_id,
                attempt,
                owner,
                fence,
                payload: self.payload,
                token,
            },
            self.due,
            confirmed,
        ))
    }
}

async fn witness_live_claim(
    tx: &mut Transaction<'_, Postgres>,
    lease: &EnrichLease,
    due: &str,
    expires: &str,
) -> Result<(), Error> {
    let live: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM worker_job.jobs
         WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
           AND payload=$4 AND state='leased' AND terminal_code IS NULL
           AND due_at::text=$5 AND lease_until::text=$6 AND lease_until>clock_timestamp()
           AND lease_owner=$7::text::uuid AND fence=$8)",
    )
    .bind(&lease.key)
    .bind(lease.source_id)
    .bind(lease.attempt)
    .bind(&lease.payload)
    .bind(due)
    .bind(expires)
    .bind(&lease.owner)
    .bind(lease.fence)
    .fetch_one(&mut **tx)
    .await?;
    if live {
        Ok(())
    } else {
        Err(Error::ReceiptNotRecorded)
    }
}

impl Intake {
    /// Claims one EVM token job after bounded repair; None means no lease this pass.
    pub async fn claim_enrich(&self) -> Result<Option<EnrichLease>, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let expired = park_final_leases(&mut tx, FinalLeaseLane::Evm).await?;
        let remaining = FINAL_PASS_LIMIT
            - i64::try_from(expired.len()).map_err(|_| Error::ReceiptNotRecorded)?;
        let rows: Vec<CandidateRow> = sqlx::query_as(EVM_CANDIDATES)
            .bind(remaining)
            .fetch_all(&mut *tx)
            .await?;
        if rows.is_empty() && expired.is_empty() {
            tx.rollback().await?;
            return Ok(None);
        }
        let mut parked = Vec::new();
        let mut claim = None;
        for candidate in rows.into_iter().map(Candidate::from) {
            if let Some(token) = candidate.evm_token() {
                claim = Some(candidate.lease(&mut tx, token).await?);
                break;
            }
            candidate.park(&mut tx).await?;
            parked.push(candidate);
        }
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        witness_final_leases(&mut tx, &expired).await?;
        for candidate in &parked {
            candidate.witness_parked(&mut tx).await?;
        }
        if let Some((lease, due, expires)) = &claim {
            witness_live_claim(&mut tx, lease, due, expires).await?;
            self.track_claim("enrich", Some((&lease.key, &lease.owner, lease.fence)))?;
        } else {
            self.track_claim("enrich", None)?;
        }
        tx.commit().await?;
        Ok(claim.map(|(lease, _, _)| lease))
    }

    /// Commits one prepared observation from each required EVM source with the terminal marker.
    /// Provider I/O and unavailable-source classification belong outside this transaction.
    pub async fn store_enrichment(
        &self,
        lease: EnrichLease,
        batch: [MetadataObservation; 2],
    ) -> Result<StoreObservation, Error> {
        let [one, two] = batch;
        let (gecko, trust) = match (one.source.as_str(), two.source.as_str()) {
            ("geckoterminal", "trust-wallet") => (one, two),
            ("trust-wallet", "geckoterminal") => (two, one),
            _ => return Err(Error::InvalidConfig),
        };
        let observed = |row: MetadataObservation| DisplayAnswer::Observed {
            at: row.observed_at,
            extra: row.extra,
        };
        self.store_display(
            lease,
            DisplayAnswers {
                geckoterminal: observed(gecko),
                trust_wallet: observed(trust),
            },
        )
        .await
    }

    /// Commit only after both display adapters have answered. A transient failure
    /// consumes one attempt without persisting a partial declaration.
    pub async fn store_display(
        &self,
        lease: EnrichLease,
        answers: DisplayAnswers,
    ) -> Result<StoreObservation, Error> {
        let Some(prepared) = answers.prepare()? else {
            return self.retry_display(&lease).await;
        };
        let address = evm_hex(&lease.token).ok_or(Error::ReceiptNotRecorded)?;
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let live: bool = sqlx::query_scalar(FIND_ACTIVE)
            .bind(&lease.key)
            .bind(lease.source_id)
            .bind(lease.attempt)
            .bind(&lease.payload)
            .bind(&lease.owner)
            .bind(lease.fence)
            .fetch_one(&mut *tx)
            .await?;
        if !live {
            return Ok(StoreObservation::LeaseLost);
        }
        let token_id: Option<i64> = sqlx::query_scalar(
            "SELECT t.token_id FROM asset.tokens t JOIN network.chains n USING(chain_no)
             WHERE n.caip2=$1 AND n.vm='evm' AND t.address=decode($2,'hex')",
        )
        .bind(&lease.token.chain)
        .bind(address)
        .fetch_optional(&mut *tx)
        .await?;
        let token_id = token_id.ok_or(Error::ReceiptNotRecorded)?;
        write_declarations(&mut tx, token_id, &prepared).await?;
        let marked: Option<i64> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='done',lease_until=NULL,lease_owner=NULL,finished_at=clock_timestamp(),terminal_code=NULL
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
               AND payload=$4 AND state='leased' AND lease_until>clock_timestamp()
             RETURNING outbox_id",
        )
        .bind(&lease.key)
        .bind(lease.source_id)
        .bind(lease.attempt)
        .bind(&lease.payload)
        .fetch_optional(&mut *tx)
        .await?;
        if marked != Some(lease.source_id) {
            return Err(Error::ReceiptNotRecorded);
        }
        // Flush deferred triggers now; neither witness may be invalidated by later writes.
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        let witnessed: bool = sqlx::query_scalar(
            "SELECT EXISTS (
                SELECT 1 FROM worker_job.jobs
                WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
                  AND payload=$4 AND state='done' AND lease_until IS NULL AND terminal_code IS NULL)",
        ).bind(&lease.key).bind(lease.source_id).bind(lease.attempt).bind(&lease.payload)
         .fetch_one(&mut *tx).await?;
        if !witnessed {
            return Err(Error::ReceiptNotRecorded);
        }
        let stored = witness_declarations(&mut tx, token_id, &prepared).await?;
        tx.commit().await?;
        Ok(if prepared.is_empty() {
            StoreObservation::Unavailable
        } else if stored {
            StoreObservation::Stored
        } else {
            StoreObservation::Superseded
        })
    }
}

async fn write_declarations(
    tx: &mut Transaction<'_, Postgres>,
    token_id: i64,
    prepared: &display::PreparedRows,
) -> Result<(), Error> {
    for (source, at, extra) in prepared {
        let past_or_present: bool = sqlx::query_scalar(
            "SELECT to_timestamp($1::bigint::double precision)<=clock_timestamp()",
        )
        .bind(*at)
        .fetch_one(&mut **tx)
        .await?;
        if !past_or_present {
            return Err(Error::InvalidConfig);
        }
        sqlx::query(
            "INSERT INTO asset.metadata(token_id,source,extra,fetched_at)
                 VALUES($1,$2,$3::text::jsonb,to_timestamp($4::bigint::double precision))
                 ON CONFLICT(token_id,source) DO UPDATE
                   SET extra=excluded.extra,fetched_at=excluded.fetched_at
                   WHERE asset.metadata.fetched_at<excluded.fetched_at",
        )
        .bind(token_id)
        .bind(source)
        .bind(extra)
        .bind(*at)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}
async fn witness_declarations(
    tx: &mut Transaction<'_, Postgres>,
    token_id: i64,
    prepared: &display::PreparedRows,
) -> Result<bool, Error> {
    let mut stored = false;
    for (source, at, extra) in prepared {
        let observed: Option<bool> = sqlx::query_scalar(
                "SELECT CASE
                    WHEN fetched_at>to_timestamp($4::bigint::double precision) THEN false
                    WHEN fetched_at=to_timestamp($4::bigint::double precision) AND extra=$3::text::jsonb THEN true
                 END
                 FROM asset.metadata WHERE token_id=$1 AND source=$2 FOR SHARE",
            ).bind(token_id).bind(source).bind(extra).bind(*at).fetch_optional(&mut **tx).await?.flatten();
        stored |= observed.ok_or(Error::ReceiptNotRecorded)?;
    }

    Ok(stored)
}

fn evm_hex(token: &Token) -> Option<&str> {
    let chain = token.chain.strip_prefix("eip155:")?;
    let hex = token.token.strip_prefix("0x")?;
    (chain.parse::<u64>().ok()?.to_string() == chain
        && hex.len() == 40
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
        && hex.bytes().any(|b| b != b'0'))
    .then_some(hex)
}
