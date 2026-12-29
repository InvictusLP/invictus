//! Backfill from verified manager logs. Each chain's logs have already been decoded and checked against its headers.
use crate::intake::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Log {
    pub position_ref: String,
    pub block: i64,
    pub idx: i32,
    pub tx: String,
    pub at_s: i64,
    #[serde(flatten)]
    pub event: Event,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "event")]
pub enum Event {
    Transfer { sender: String, receiver: String },
    IncreaseLiquidity { a0: String, a1: String },
    DecreaseLiquidity { a0: String, a1: String },
    Collect { a0: String, a1: String },
}

pub struct Chain {
    pub chain_no: i16,
    pub variant_id: i32,
    pub logs: Vec<Log>,
}

fn hex(text: &str, len: usize) -> bool {
    text.len() == len
        && text
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(in crate::intake) fn amount(text: &str) -> bool {
    const MAX: &str =
        "115792089237316195423570985008687907853269984665640564039457584007913129639935";
    !text.is_empty()
        && (text.len() < MAX.len() || text.len() == MAX.len() && text <= MAX)
        && text.bytes().all(|c| c.is_ascii_digit())
        && (text == "0" || !text.starts_with('0'))
}

impl Log {
    fn valid(&self) -> bool {
        let n = self.position_ref.len();
        (2..=64).contains(&n)
            && n.is_multiple_of(2)
            && hex(&self.position_ref, n)
            && (n == 2 || !self.position_ref.starts_with("00"))
            && self.block >= 0
            && self.idx >= 0
            && hex(&self.tx, 64)
            && (0..=253402300799).contains(&self.at_s)
            && match &self.event {
                Event::Transfer { sender, receiver } => hex(sender, 40) && hex(receiver, 40),
                Event::IncreaseLiquidity { a0, a1 }
                | Event::DecreaseLiquidity { a0, a1 }
                | Event::Collect { a0, a1 } => amount(a0) && amount(a1),
            }
    }
}

pub(in crate::intake) fn address(job: &queue::Job) -> Result<String, Error> {
    if job.kind() != "wallet-backfill"
        || !matches!(admit("wallet.added",Some(job.payload())),Ok(Admitted::Wallet(key)) if key==job.key())
    {
        return Err(Error::InvalidConfig);
    }
    let payload: serde_json::Value =
        serde_json::from_str(job.payload()).map_err(|_| Error::InvalidConfig)?;
    let address = payload["wallet"]
        .as_str()
        .and_then(|s| s.strip_prefix("evm:0x"))
        .ok_or(Error::InvalidConfig)?
        .to_ascii_lowercase();
    if !hex(&address, 40) {
        return Err(Error::InvalidConfig);
    }
    Ok(address)
}

pub(in crate::intake) fn ordered(logs: &[Log]) -> bool {
    logs.iter().all(Log::valid)
        && logs
            .windows(2)
            .all(|p| (p[0].block, p[0].idx) < (p[1].block, p[1].idx))
}

/// What one wallet held and moved, from the whole ordered history of each position. The same history adds no row.
pub(in crate::intake) async fn record(
    conn: &mut sqlx::PgConnection,
    logs: &str,
    address: &str,
    chain_no: i16,
    variant_id: i32,
) -> Result<(), Error> {
    let history: String = sqlx::query_scalar(concat!(
        "WITH holdings AS (",
        include_str!("ledger.sql"),
        ")
         SELECT coalesce(jsonb_agg(to_jsonb(h)),'[]'::jsonb)::text FROM holdings h"
    ))
    .bind(logs)
    .bind(address)
    .fetch_one(&mut *conn)
    .await?;
    for statement in [include_str!("holdings.sql"), include_str!("moves.sql")] {
        sqlx::query(statement)
            .bind(&history)
            .bind(address)
            .bind(chain_no)
            .bind(variant_id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

impl Intake {
    pub async fn backfill(&self, job: &queue::Job, chains: &[Chain]) -> Result<(), Error> {
        let address = address(job)?;
        for chain in chains {
            if !ordered(&chain.logs) {
                return Err(Error::InvalidConfig);
            }
        }
        self.complete(job, async |conn| {
            for chain in chains {
                if chain.logs.is_empty() {
                    continue;
                }
                let logs = serde_json::to_string(&chain.logs).map_err(|_| Error::InvalidConfig)?;
                record(conn, &logs, &address, chain.chain_no, chain.variant_id).await?;
            }
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn amounts_are_canonical_unsigned_evm_words() {
        assert!(amount("0"));
        assert!(amount("1461501637330902918203684832716283019655932542976"));
        for bad in [
            "-1",
            "00",
            "1e18",
            "1.0",
            "",
            "115792089237316195423570985008687907853269984665640564039457584007913129639936",
        ] {
            assert!(!amount(bad));
        }
    }
}
