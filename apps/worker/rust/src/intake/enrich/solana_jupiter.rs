//! Fenced Solana declarations and first-known creation time.
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::{final_expiry::expired_final_visible, *};

pub(super) const MAINNET: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const MAX_BODY: usize = 1 << 20;

pub enum JupiterRead<'a> {
    Body(&'a [u8]),
    Missing,
    Transient,
}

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
}

impl Intake {
    /// A distinct Solana mainnet lane with its own token admission.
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
                let (lease, due, expires) = candidate.lease(&mut tx, token).await?;
                claimed = Some((SolanaEnrichLease { lease, mint }, due, expires));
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
        let count =
            u8::try_from(parked.len() + expired.len()).map_err(|_| Error::ReceiptNotRecorded)?;
        let outcome = if let Some((lease, due, expires)) = claimed {
            witness_live_claim(&mut tx, &lease.lease, &due, &expires).await?;
            SolanaJupiterClaim::Claimed {
                lease,
                parked: count,
            }
        } else {
            let parked = std::num::NonZeroU8::new(count).ok_or(Error::ReceiptNotRecorded)?;
            SolanaJupiterClaim::Progress { parked }
        };
        if let SolanaJupiterClaim::Claimed { lease, .. } = &outcome {
            let lease = &lease.lease;
            self.track_claim("enrich", Some((&lease.key, &lease.owner, lease.fence)))?;
        } else {
            self.track_claim("enrich", None)?;
        }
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
        // Preserve the narrower bound of the original offline fixture API.
        if body.len() > 128 * 1024 {
            return Err(Error::InvalidConfig);
        }
        let Some(input) = prepare(claimed.mint(), body, fetched_at)? else {
            return Ok(SolanaJupiterOutcome::NoEffect);
        };
        self.commit_solana(claimed, input, Vec::new(), fetched_at)
            .await
    }

    /// As with EVM, never write a partial set when a provider is transiently unavailable.
    pub async fn store_solana_results(
        &self,
        claimed: &SolanaEnrichLease,
        answers: DisplayAnswers,
        launch: JupiterRead<'_>,
        fetched_at: i64,
    ) -> Result<StoreObservation, Error> {
        let Some(rows) = answers.prepare()? else {
            return self.retry_display(&claimed.lease).await;
        };
        let input = match launch {
            JupiterRead::Transient => return self.retry_display(&claimed.lease).await,
            JupiterRead::Missing => None,
            JupiterRead::Body(bytes) => prepare(claimed.mint(), bytes, fetched_at)?,
        };
        let empty = rows.is_empty() && input.is_none();
        let input = input.unwrap_or(Prepared {
            launchpad: None,
            created: None,
        });
        Ok(
            match self.commit_solana(claimed, input, rows, fetched_at).await? {
                SolanaJupiterOutcome::Stored => StoreObservation::Stored,
                SolanaJupiterOutcome::Superseded if empty => StoreObservation::Unavailable,
                SolanaJupiterOutcome::Superseded => StoreObservation::Superseded,
                SolanaJupiterOutcome::LeaseLost => StoreObservation::LeaseLost,
                SolanaJupiterOutcome::NoEffect => return self.retry_display(&claimed.lease).await,
            },
        )
    }

    async fn commit_solana(
        &self,
        claimed: &SolanaEnrichLease,
        input: Prepared,
        mut rows: display::PreparedRows,
        fetched_at: i64,
    ) -> Result<SolanaJupiterOutcome, Error> {
        if !(1..=253_402_300_799).contains(&fetched_at) {
            return Err(Error::InvalidConfig);
        }
        let lease = &claimed.lease;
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
        let Some((token_id, previous)) = read_token(&mut tx, &claimed.mint).await? else {
            return Ok(SolanaJupiterOutcome::NoEffect);
        };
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
        if let Some(launchpad) = input.launchpad {
            rows.push((
                "jupiter",
                fetched_at,
                serde_json::json!({"launchpad":launchpad}).to_string(),
            ));
        }
        write_declarations(&mut tx, token_id, &rows).await?;
        let marked: Option<bool> = sqlx::query_scalar(
            "UPDATE worker_job.jobs SET state='done',lease_until=NULL,lease_owner=NULL,finished_at=clock_timestamp(),terminal_code=NULL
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
        if !witnessed || read_token(&mut tx, &claimed.mint).await? != Some((token_id, expected)) {
            return Err(Error::ReceiptNotRecorded);
        }
        stored |= witness_declarations(&mut tx, token_id, &rows).await?;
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
) -> Result<Option<(i64, Option<String>)>, Error> {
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
    if found.len() > 1 {
        return Err(Error::ReceiptNotRecorded);
    }
    Ok(found.pop())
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
