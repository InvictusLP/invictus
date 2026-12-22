//! Prepared Jupiter observations only; no provider, finality or live ownership authority.
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::{
    *,
    final_expiry::{FINAL_PASS_LIMIT, expired_final_visible},
};

pub(super) const MAINNET: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const MAX_BODY: usize = 128 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PreparedDisplayStatus {
    /// The caller independently observed a permanent not-found response.
    WitnessedNotFound,
    OtherOrUnknown,
}

pub struct OtherSources {
    pub geckoterminal: PreparedDisplayStatus,
    pub trust_wallet: PreparedDisplayStatus,
}

#[derive(Debug, Eq, PartialEq)]
pub enum SolanaJupiterOutcome {
    Stored,
    Superseded,
    LeaseLost,
    /// The prepared inputs do not establish this narrow completion path.
    NoEffect,
}

#[derive(Debug)]
pub struct SolanaEnrichLease {
    lease: EnrichLease,
    mint: [u8; 32],
}

impl SolanaEnrichLease {
    pub fn mint(&self) -> &str {
        self.lease.address()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JupiterRow {
    id: String,
    launchpad: Option<String>,
    created_at: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
struct Prepared {
    launchpad: Option<String>,
    created: Option<i64>,
}

fn timestamp(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if !text.is_ascii() || bytes.get(10) != Some(&b'T') || text.ends_with('z') {
        return None;
    }
    let end = if text.ends_with('Z') {
        text.len() - 1
    } else {
        text.len().checked_sub(6)?
    };
    if end == 16 {
        let normalized = format!("{}:00{}", &text[..end], &text[end..]);
        return OffsetDateTime::parse(&normalized, &Rfc3339)
            .ok()
            .map(|dt| dt.unix_timestamp());
    }
    if end < 19 || bytes.get(17..19)? == b"60" {
        return None;
    }
    OffsetDateTime::parse(text, &Rfc3339)
        .ok()
        .map(|dt| dt.unix_timestamp())
}

fn prepare(mint: &str, body: &[u8], fetched_at: i64) -> Result<Option<Prepared>, Error> {
    if body.len() > MAX_BODY || !(1..=253_402_300_799).contains(&fetched_at) {
        return Err(Error::InvalidConfig);
    }
    let rows: Vec<JupiterRow> = serde_json::from_slice(body).map_err(|_| Error::InvalidConfig)?;
    if rows.len() > 20 {
        return Err(Error::InvalidConfig);
    }
    let mut found = None;
    for row in rows {
        if row.id.chars().count() > 100
            || row.launchpad.as_ref().is_some_and(|name| {
                !(1..=80).contains(&name.chars().count()) || name.contains('\0')
            })
        {
            return Err(Error::InvalidConfig);
        }
        let created = match row.created_at {
            Some(text) => Some(timestamp(&text).ok_or(Error::InvalidConfig)?),
            None => None,
        };
        if row.id == mint && found.is_none() {
            let first = Prepared {
                launchpad: row.launchpad,
                created,
            };
            if first
                .created
                .is_some_and(|created| !(1..=fetched_at).contains(&created))
            {
                return Err(Error::InvalidConfig);
            }
            found = Some(first);
        }
    }
    Ok(found.filter(|input| input.launchpad.is_some() || input.created.is_some()))
}

// This source filter is intentionally no wider than the existing due Solana lane.
macro_rules! due_solana {
    () => {
        " FROM worker_job.jobs j
          CROSS JOIN LATERAL (SELECT CASE WHEN payload IS JSON OBJECT THEN payload::jsonb END AS event) p
          WHERE kind='enrich' AND attempts<5 AND event->>'type'='token.discovered'
            AND event->>'chain'=$1 AND event->>'token' ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
            AND ((state='queued' AND due_at<=clock_timestamp())
              OR (state='leased' AND lease_until<=clock_timestamp())) "
    };
}

const CANDIDATES: &str = concat!(
    "SELECT key,outbox_id,attempts,payload,state,due_at::text,lease_until::text",
    due_solana!(),
    "ORDER BY CASE WHEN state='leased' THEN lease_until ELSE due_at END, outbox_id
     LIMIT $2 FOR UPDATE OF j SKIP LOCKED",
);
const VISIBLE: &str = concat!("SELECT EXISTS (SELECT 1", due_solana!(), ")");

/// A bounded Solana claim pass. A parked row stays as a terminal receipt; no
/// provider attempt was consumed or market state changed by parking it.
#[derive(Debug)]
pub enum SolanaJupiterClaim {
    Claimed {
        lease: SolanaEnrichLease,
        parked: u8,
    },
    Progress {
        parked: std::num::NonZeroU8,
    },
    /// Due work was visible but no row could be locked in this pass.
    Retry,
    /// No eligible due row was visible at the final read, not a coverage claim.
    Empty,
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
    fn token(&self) -> Option<(Token, [u8; 32])> {
        if admit("token.discovered", Some(&self.payload)) != Ok(Admitted::Token(self.key.clone())) {
            return None;
        }
        let token = serde_json::from_str::<Token>(&self.payload).ok()?;
        let mut mint = [0; 32];
        if token.chain != MAINNET
            || bs58::decode(&token.token).onto(&mut mint).ok() != Some(32)
            || bs58::encode(mint).into_string() != token.token
        {
            return None;
        }
        Some((token, mint))
    }

    async fn park(&self, tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
        let changed: Option<bool> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='dead', lease_until=NULL, terminal_code='corrupt_job'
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
        mint: [u8; 32],
    ) -> Result<(SolanaEnrichLease, String, String), Error> {
        let attempt = self.attempts + 1;
        let confirmed: Option<String> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='leased',attempts=$8,terminal_code=NULL,
               lease_until=clock_timestamp()+make_interval(secs=>$9::bigint::double precision)
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state=$5 AND due_at::text=$6 AND lease_until::text IS NOT DISTINCT FROM $7
               AND ((state='queued' AND due_at<=clock_timestamp())
                 OR (state='leased' AND lease_until<=clock_timestamp()))
             RETURNING CASE WHEN key=$1 AND outbox_id=$2 AND attempts=$8 AND payload=$4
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
        .await?
        .flatten();
        let confirmed = confirmed.ok_or(Error::ReceiptNotRecorded)?;
        Ok((
            SolanaEnrichLease {
                lease: EnrichLease {
                    key: self.key,
                    source_id: self.source_id,
                    attempt,
                    payload: self.payload,
                    token,
                },
                mint,
            },
            self.due,
            confirmed,
        ))
    }
}

impl Intake {
    /// A distinct Solana mainnet lane. The original EVM claimant is not changed.
    pub async fn claim_solana_jupiter(&self) -> Result<SolanaJupiterClaim, Error> {
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let expired = park_final_leases(&mut tx, FinalLeaseLane::Solana).await?;
        // Final expiries and normal claims share this lane's existing eight-row budget.
        let remaining = FINAL_PASS_LIMIT
            - i64::try_from(expired.len()).map_err(|_| Error::ReceiptNotRecorded)?;
        let rows: Vec<CandidateRow> = sqlx::query_as(CANDIDATES)
            .bind(MAINNET)
            .bind(remaining)
            .fetch_all(&mut *tx)
            .await?;
        if rows.is_empty() && expired.is_empty() {
            let visible: bool = sqlx::query_scalar(VISIBLE)
                .bind(MAINNET)
                .fetch_one(&mut *tx)
                .await?;
            let visible = visible || expired_final_visible(&mut tx, FinalLeaseLane::Solana).await?;
            tx.rollback().await?;
            return Ok(if visible {
                SolanaJupiterClaim::Retry
            } else {
                SolanaJupiterClaim::Empty
            });
        }
        let mut parked = Vec::new();
        let mut claimed = None;
        for candidate in rows.into_iter().map(Candidate::from) {
            if let Some((token, mint)) = candidate.token() {
                claimed = Some(candidate.lease(&mut tx, token, mint).await?);
                break;
            }
            candidate.park(&mut tx).await?;
            parked.push(candidate);
        }
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        for candidate in &parked {
            candidate.witness_parked(&mut tx).await?;
        }
        witness_final_leases(&mut tx, &expired).await?;
        let count = u8::try_from(parked.len() + expired.len()).map_err(|_| Error::ReceiptNotRecorded)?;
        let outcome = if let Some((lease, due, expires)) = claimed {
            let live: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT FROM worker_job.jobs
                 WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
                   AND payload=$4 AND state='leased' AND terminal_code IS NULL
                   AND due_at::text=$5 AND lease_until::text=$6 AND lease_until>clock_timestamp())",
            )
            .bind(&lease.lease.key)
            .bind(lease.lease.source_id)
            .bind(lease.lease.attempt)
            .bind(&lease.lease.payload)
            .bind(due)
            .bind(expires)
            .fetch_one(&mut *tx)
            .await?;
            if !live {
                return Err(Error::ReceiptNotRecorded);
            }
            SolanaJupiterClaim::Claimed {
                lease,
                parked: count,
            }
        } else {
            let parked = std::num::NonZeroU8::new(count).ok_or(Error::ReceiptNotRecorded)?;
            SolanaJupiterClaim::Progress { parked }
        };
        tx.commit().await?;
        Ok(outcome)
    }

    /// Only the narrow case where both display sources explicitly gave a permanent
    /// not-found response may complete here. Unknown/transient sources or no Jupiter
    /// figures leave the lease available to normal retries. The caller owns capture.
    pub async fn store_solana_jupiter(
        &self,
        claimed: &SolanaEnrichLease,
        body: &[u8],
        fetched_at: i64,
        others: OtherSources,
    ) -> Result<SolanaJupiterOutcome, Error> {
        if !matches!(
            (others.geckoterminal, others.trust_wallet),
            (
                PreparedDisplayStatus::WitnessedNotFound,
                PreparedDisplayStatus::WitnessedNotFound
            )
        ) {
            return Ok(SolanaJupiterOutcome::NoEffect);
        }
        let lease = &claimed.lease;
        let Some(input) = prepare(lease.address(), body, fetched_at)? else {
            return Ok(SolanaJupiterOutcome::NoEffect);
        };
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
            return Ok(SolanaJupiterOutcome::LeaseLost);
        }
        let acceptable: bool = sqlx::query_scalar(
            "SELECT to_timestamp($1::bigint::double precision)<=clock_timestamp()",
        )
        .bind(fetched_at)
        .fetch_one(&mut *tx)
        .await?;
        if !acceptable {
            return Err(Error::InvalidConfig);
        }
        let (token_id, previous) = read_token(&mut tx, &claimed.mint).await?;
        let mut stored = false;
        let expected = match (previous, input.created) {
            (None, Some(created)) => {
                let written: Option<String> = sqlx::query_scalar(
                    "UPDATE asset.tokens SET created_on_chain_at=to_timestamp($2::bigint::double precision)
                     WHERE token_id=$1 AND created_on_chain_at IS NULL
                     RETURNING CASE WHEN created_on_chain_at=to_timestamp($2::bigint::double precision)
                         THEN created_on_chain_at::text END",
                ).bind(token_id).bind(created).fetch_optional(&mut *tx).await?.flatten();
                stored = true;
                Some(written.ok_or(Error::ReceiptNotRecorded)?)
            }
            (previous, _) => previous,
        };
        let extra = input
            .launchpad
            .map(|launchpad| serde_json::json!({"launchpad": launchpad}).to_string());
        if let Some(extra) = &extra {
            sqlx::query(
                "INSERT INTO asset.metadata(token_id,source,extra,fetched_at)
                 VALUES($1,'jupiter',$2::text::jsonb,to_timestamp($3::bigint::double precision))
                 ON CONFLICT(token_id,source) DO UPDATE SET extra=excluded.extra,fetched_at=excluded.fetched_at
                   WHERE asset.metadata.fetched_at<excluded.fetched_at",
            ).bind(token_id).bind(extra).bind(fetched_at).execute(&mut *tx).await?;
        }
        let marked: Option<bool> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='done',lease_until=NULL,terminal_code=NULL
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3
               AND payload=$4 AND state='leased' AND lease_until>clock_timestamp()
             RETURNING key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state='done' AND lease_until IS NULL AND terminal_code IS NULL",
        )
        .bind(&lease.key)
        .bind(lease.source_id)
        .bind(lease.attempt)
        .bind(&lease.payload)
        .fetch_optional(&mut *tx)
        .await?;
        if marked != Some(true) {
            return Err(Error::ReceiptNotRecorded);
        }
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await?;
        let witnessed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM worker_job.jobs
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND attempts=$3 AND payload=$4
               AND state='done' AND lease_until IS NULL AND terminal_code IS NULL)",
        )
        .bind(&lease.key)
        .bind(lease.source_id)
        .bind(lease.attempt)
        .bind(&lease.payload)
        .fetch_one(&mut *tx)
        .await?;
        if !witnessed || read_token(&mut tx, &claimed.mint).await? != (token_id, expected) {
            return Err(Error::ReceiptNotRecorded);
        }
        if let Some(extra) = extra {
            let observed: Option<bool> = sqlx::query_scalar(
                "SELECT CASE
                    WHEN fetched_at>to_timestamp($3::bigint::double precision) THEN false
                    WHEN fetched_at=to_timestamp($3::bigint::double precision)
                        AND extra=$2::text::jsonb THEN true END
                 FROM asset.metadata WHERE token_id=$1 AND source='jupiter' FOR SHARE",
            )
            .bind(token_id)
            .bind(extra)
            .bind(fetched_at)
            .fetch_optional(&mut *tx)
            .await?
            .flatten();
            stored |= observed.ok_or(Error::ReceiptNotRecorded)?;
        }
        tx.commit().await?;
        Ok(if stored {
            SolanaJupiterOutcome::Stored
        } else {
            SolanaJupiterOutcome::Superseded
        })
    }
}

async fn read_token(
    tx: &mut Transaction<'_, Postgres>,
    mint: &[u8; 32],
) -> Result<(i64, Option<String>), Error> {
    let mut found: Vec<(i64, Option<String>)> = sqlx::query_as(
        "SELECT t.token_id,t.created_on_chain_at::text
         FROM asset.tokens t JOIN network.chains n USING(chain_no)
         WHERE n.caip2=$1 AND n.vm='svm' AND t.vm='svm' AND t.address=$2
         LIMIT 2 FOR UPDATE OF t",
    )
    .bind(MAINNET)
    .bind(mint.as_slice())
    .fetch_all(&mut **tx)
    .await?;
    if found.len() != 1 {
        return Err(Error::ReceiptNotRecorded);
    }
    found.pop().ok_or(Error::ReceiptNotRecorded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_mint_and_top_level_timestamp_are_admitted() {
        let mint = bs58::encode([7; 32]).into_string();
        let at = 1_793_900_000;
        let exact = serde_json::json!([
            {"id": mint.to_lowercase(),"createdAt": "2024-01-01T00:00:00Z"},
            {"id": mint,"launchpad":"pump.fun","createdAt":"2025-01-02T08:34:05.999+05:30",
             "firstPool":{"createdAt":"2024-07-02T00:00:00Z"}}
        ]);
        let data = prepare(&mint, exact.to_string().as_bytes(), at)
            .unwrap()
            .unwrap();
        assert_eq!(data.launchpad.as_deref(), Some("pump.fun"));
        assert_eq!(data.created, Some(1_735_787_045));
        for body in [
            serde_json::json!([{"id":mint.to_lowercase(),"launchpad":"lookalike"}]),
            serde_json::json!([{"id":mint,"firstPool":{"createdAt":"2025-01-02T03:04:05Z"}}]),
            serde_json::json!([{"id":mint,"createdAt":null,"launchpad":null}]),
        ] {
            assert_eq!(
                prepare(&mint, body.to_string().as_bytes(), at).unwrap(),
                None
            );
        }
        let body = serde_json::json!([{"id":mint,"launchpad":"pump.fun","firstPool":{"createdAt":"2024-07-02T00:00:00Z"}}]);
        assert_eq!(
            prepare(&mint, body.to_string().as_bytes(), at)
                .unwrap()
                .unwrap()
                .created,
            None
        );
    }

    #[test]
    fn exact_pinned_retained_provider_fixture_matches_the_incumbent() {
        const ARCHIVE: &[u8] = include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/providers/tests/fixtures/jupiter-tokens-v2-search-solana.json"
        ));
        const MINT: &str = "DHxM6TfgiWJXLZd5B4UMXoCWQ7nRGfP8teFd3b4wpump";
        let recorded = prepare(MINT, ARCHIVE, 1_793_900_000).unwrap().unwrap();
        assert_eq!(recorded.launchpad.as_deref(), Some("pump.fun"));
        assert_eq!(recorded.created, Some(1_792_190_467));
        let mut omitted: Value = serde_json::from_slice(ARCHIVE).unwrap();
        omitted[0].as_object_mut().unwrap().remove("createdAt");
        let omitted = prepare(MINT, omitted.to_string().as_bytes(), 1_793_900_000)
            .unwrap()
            .unwrap();
        assert_eq!(omitted.launchpad.as_deref(), Some("pump.fun"));
        assert_eq!(omitted.created, None);
    }

    #[test]
    fn timestamp_offsets_bounds_and_unverified_input_fail_closed() {
        assert_eq!(timestamp("2025-01-02T03:04Z"), Some(1_735_787_040));
        for invalid in [
            "2025-01-02T03:04:60Z",
            "2025-01-02 03:04:05Z",
            "2025-01-02T03:04:05z",
            "2025-02-29T03:04:05Z",
            "2025-01-02T03:04:05",
            "💡",
        ] {
            assert!(timestamp(invalid).is_none());
        }
        assert!(prepare("mint", &vec![b' '; MAX_BODY + 1], 1).is_err());
        let invalid = serde_json::json!([{"id":"mint","createdAt":"2025-01-02T03:04:05Z"}]);
        assert!(prepare("mint", invalid.to_string().as_bytes(), 1).is_err());
    }
}
