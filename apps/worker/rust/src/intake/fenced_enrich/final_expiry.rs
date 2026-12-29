use super::*;

pub(super) const FINAL_PASS_LIMIT: i64 = 8;

#[derive(Clone, Copy)]
pub(super) enum FinalLeaseLane {
    Evm,
    #[cfg(feature = "solana-jupiter-enrich")]
    Solana,
}
impl FinalLeaseLane {
    fn selector(self) -> &'static str {
        match self {
            Self::Evm => "evm",
            #[cfg(feature = "solana-jupiter-enrich")]
            Self::Solana => super::solana_jupiter::MAINNET,
        }
    }
}

macro_rules! final_scope {
    () => {
        " FROM worker_job.jobs j
         CROSS JOIN LATERAL (SELECT CASE WHEN payload IS JSON OBJECT THEN payload::jsonb END AS event) p
         WHERE kind='enrich' AND attempts=5 AND state='leased'
           AND terminal_code IS NULL AND lease_until<=clock_timestamp()
           AND event->>'type'='token.discovered'
           AND CASE WHEN $1::text='evm' THEN
               event->>'chain' ~ '^eip155:(0|[1-9][0-9]{0,18})$'
               AND event->>'token' ~ '^0x[0-9a-fA-F]{40}$'
               AND event->>'token'<>('0x'||repeat('0',40))
             ELSE event->>'chain'=$1 AND event->>'token' ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
           END "
    };
}

// A suppressed UPDATE must leave an expected candidate and a missing receipt.
const EXPIRE: &str = concat!(
    "WITH expired AS MATERIALIZED (
       SELECT key,outbox_id,payload,due_at,lease_until",
    final_scope!(),
    "ORDER BY lease_until,outbox_id LIMIT $2 FOR UPDATE OF j SKIP LOCKED
     ), parked AS (
       UPDATE worker_job.jobs j
          SET state='dead',lease_until=NULL,lease_owner=NULL,finished_at=clock_timestamp(),
              last_error='lease_expired',terminal_code='final_lease_expired'
         FROM expired e
        WHERE j.kind='enrich' AND j.key=e.key AND j.outbox_id=e.outbox_id
          AND j.payload=e.payload AND j.attempts=5 AND j.due_at=e.due_at
          AND j.state='leased' AND j.lease_until=e.lease_until
          AND j.terminal_code IS NULL AND j.lease_until<=clock_timestamp()
        RETURNING e.outbox_id AS id,
          j.kind='enrich' AND j.key=e.key AND j.outbox_id=e.outbox_id AND j.payload=e.payload
          AND j.attempts=5 AND j.due_at=e.due_at AND j.state='dead'
          AND j.lease_until IS NULL AND j.terminal_code='final_lease_expired' AS confirmed
     )
     SELECT e.key,e.outbox_id,e.payload,e.due_at::text,p.confirmed
       FROM expired e LEFT JOIN parked p ON p.id=e.outbox_id",
);

type ExpiredFinalRow = (String, i64, String, String, Option<bool>);

pub(super) struct FinalReceipt {
    key: String,
    id: i64,
    payload: String,
    due: String,
}

pub(super) async fn park_final_leases(
    tx: &mut Transaction<'_, Postgres>,
    lane: FinalLeaseLane,
) -> Result<Vec<FinalReceipt>, Error> {
    let rows: Vec<ExpiredFinalRow> = sqlx::query_as(EXPIRE)
        .bind(lane.selector())
        .bind(FINAL_PASS_LIMIT)
        .fetch_all(&mut **tx)
        .await?;
    rows.into_iter()
        .map(|(key, id, payload, due, marked)| {
            if marked == Some(true) {
                Ok(FinalReceipt {
                    key,
                    id,
                    payload,
                    due,
                })
            } else {
                Err(Error::ReceiptNotRecorded)
            }
        })
        .collect()
}

#[cfg(feature = "solana-jupiter-enrich")]
pub(super) async fn expired_final_visible(
    tx: &mut Transaction<'_, Postgres>,
    lane: FinalLeaseLane,
) -> Result<bool, Error> {
    let visible = sqlx::query_scalar(concat!("SELECT EXISTS (SELECT 1", final_scope!(), ")"))
        .bind(lane.selector())
        .fetch_one(&mut **tx)
        .await?;
    Ok(visible)
}

// Call only after all writes in this pass and after flushing deferred triggers.
pub(super) async fn witness_final_leases(
    tx: &mut Transaction<'_, Postgres>,
    receipts: &[FinalReceipt],
) -> Result<(), Error> {
    for r in receipts {
        let exact: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM worker_job.jobs
             WHERE kind='enrich' AND key=$1 AND outbox_id=$2 AND payload=$3 AND due_at::text=$4
               AND attempts=5 AND state='dead' AND lease_until IS NULL
               AND terminal_code='final_lease_expired')",
        )
        .bind(&r.key)
        .bind(r.id)
        .bind(&r.payload)
        .bind(&r.due)
        .fetch_one(&mut **tx)
        .await?;
        if !exact {
            return Err(Error::ReceiptNotRecorded);
        }
    }
    Ok(())
}
