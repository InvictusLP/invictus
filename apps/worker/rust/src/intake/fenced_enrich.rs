use serde::Deserialize;
use serde_json::Value;

use super::*;

mod final_expiry;
use final_expiry::{FinalLeaseLane, park_final_leases, witness_final_leases};

#[cfg(feature = "solana-jupiter-enrich")]
mod solana_jupiter;
#[cfg(feature = "solana-jupiter-enrich")]
pub use solana_jupiter::{
    OtherSources, PreparedDisplayStatus, SolanaEnrichLease, SolanaJupiterClaim, SolanaJupiterOutcome,
};

const LEASE_SECONDS: i64 = 45;
const CLAIM: &str = "
WITH eligible AS (
    SELECT kind,key,attempts FROM worker_job.jobs
    CROSS JOIN LATERAL (SELECT CASE WHEN payload IS JSON OBJECT THEN payload::jsonb END AS event) parsed
    WHERE kind='enrich' AND attempts<5
      AND (event->>'type')='token.discovered'
      AND (event->>'chain') ~ '^eip155:(0|[1-9][0-9]{0,18})$'
      AND (event->>'token') ~ '^0x[0-9a-fA-F]{40}$'
      AND (event->>'token')<>('0x'||repeat('0',40))
      AND ((state='queued' AND due_at<=clock_timestamp())
         OR (state='leased' AND lease_until<=clock_timestamp()))
    ORDER BY CASE WHEN state='leased' THEN lease_until ELSE due_at END, outbox_id
    LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE worker_job.jobs j
SET state='leased',attempts=j.attempts+1,
    lease_until=clock_timestamp()+make_interval(secs=>$1::bigint::double precision),
    terminal_code=NULL
FROM eligible
WHERE j.kind=eligible.kind AND j.key=eligible.key
RETURNING j.key,j.outbox_id,j.attempts,j.payload,
          j.state='leased' AND j.attempts=eligible.attempts+1 AND j.lease_until>clock_timestamp()";

const FIND_ACTIVE: &str = "
SELECT EXISTS (SELECT 1 FROM worker_job.jobs
    WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
      AND payload=$4 AND state='leased' AND lease_until>clock_timestamp()
    FOR UPDATE)";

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
    LeaseLost,
}

impl Intake {
    /// Claims only the EVM token metadata lane. Other jobs are not performed by this method.
    pub async fn claim_enrich(&self) -> Result<Option<EnrichLease>, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let expired = park_final_leases(&mut tx, FinalLeaseLane::Evm).await?;
        let row: Option<(String, i64, i32, String, Option<bool>)> = sqlx::query_as(CLAIM)
            .bind(LEASE_SECONDS)
            .fetch_optional(&mut *tx)
            .await?;
        let Some((key, source_id, attempt, payload, confirmed)) = row else {
            if !expired.is_empty() {
                sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
                    .execute(&mut *tx)
                    .await?;
                witness_final_leases(&mut tx, &expired).await?;
                tx.commit().await?;
            }
            return Ok(None);
        };
        if confirmed != Some(true)
            || admit("token.discovered", Some(&payload)) != Ok(Admitted::Token(key.clone()))
        {
            return Err(Error::ReceiptNotRecorded);
        }
        let token: Token = serde_json::from_str(&payload).map_err(|_| Error::ReceiptNotRecorded)?;
        if evm_hex(&token).is_none() {
            return Err(Error::ReceiptNotRecorded);
        }
        if !expired.is_empty() {
            sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
                .execute(&mut *tx)
                .await?;
            witness_final_leases(&mut tx, &expired).await?;
            let live: bool = sqlx::query_scalar(FIND_ACTIVE)
                .bind(&key)
                .bind(source_id)
                .bind(attempt)
                .bind(&payload)
                .fetch_one(&mut *tx)
                .await?;
            if !live {
                return Err(Error::ReceiptNotRecorded);
            }
        }
        tx.commit().await?;
        Ok(Some(EnrichLease {
            key,
            source_id,
            attempt,
            payload,
            token,
        }))
    }

    /// Commits one prepared observation from each required EVM source with the terminal marker.
    /// Provider I/O and unavailable-source classification belong outside this transaction.
    pub async fn store_enrichment(
        &self,
        lease: EnrichLease,
        batch: [MetadataObservation; 2],
    ) -> Result<StoreObservation, Error> {
        let [one, two] = &batch;
        if !matches!(
            (one.source.as_str(), two.source.as_str()),
            ("geckoterminal", "trust-wallet") | ("trust-wallet", "geckoterminal")
        ) {
            return Err(Error::InvalidConfig);
        }
        let prepared = batch.map(|entry| {
            let extra = entry.extra.to_string();
            (entry.extra.is_object()
                && extra.len() <= MAX_BYTES
                && (1..=253_402_300_799).contains(&entry.observed_at))
            .then_some((entry.source, entry.observed_at, extra))
        });
        let [Some(one), Some(two)] = prepared else {
            return Err(Error::InvalidConfig);
        };
        let mut prepared = [one, two];
        prepared.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let address = evm_hex(&lease.token).ok_or(Error::ReceiptNotRecorded)?;
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let live: bool = sqlx::query_scalar(FIND_ACTIVE)
            .bind(&lease.key)
            .bind(lease.source_id)
            .bind(lease.attempt)
            .bind(&lease.payload)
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
        for (source, at, extra) in &prepared {
            let past_or_present: bool = sqlx::query_scalar(
                "SELECT to_timestamp($1::bigint::double precision)<=clock_timestamp()",
            )
            .bind(*at)
            .fetch_one(&mut *tx)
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
            .execute(&mut *tx)
            .await?;
        }
        let marked: Option<i64> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='done',lease_until=NULL,terminal_code=NULL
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
        let mut stored = false;
        for (source, at, extra) in &prepared {
            let observed: Option<bool> = sqlx::query_scalar(
                "SELECT CASE
                    WHEN fetched_at>to_timestamp($4::bigint::double precision) THEN false
                    WHEN fetched_at=to_timestamp($4::bigint::double precision) AND extra=$3::text::jsonb THEN true
                 END
                 FROM asset.metadata WHERE token_id=$1 AND source=$2 FOR SHARE",
            ).bind(token_id).bind(source).bind(extra).bind(*at).fetch_optional(&mut *tx).await?.flatten();
            stored |= observed.ok_or(Error::ReceiptNotRecorded)?;
        }
        tx.commit().await?;
        Ok(if stored {
            StoreObservation::Stored
        } else {
            StoreObservation::Superseded
        })
    }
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
