//! Retains exactly two compiled repository observations in a disposable schema.
//! No RPC, finality, coverage, checkpoint or canonical indexing capability.
use std::{env, net::Ipv4Addr, time::Duration};

use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{
    Postgres, Transaction,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};

use crate::robinhood_archive::{ArchiveLog, ArchiveObservation, CHAIN, observations};

const SWAPS: &[u8] = include_bytes!("../../../../packages/db/tests/fixtures/robinhood-swaps.json");
const LOGS: &[u8] =
    include_bytes!("../../../../packages/protocols/tests/fixtures/uniswap-logs.json");
const SWAPS_SHA: &str = "210789ed2ffcbe4a58aa5c80dae9a4fc9a42910f4c5658f39201275fd5283474";
const LOGS_SHA: &str = "2394b9d042601893b561a934719f432389b7b92cf66e16d8ac5ee76a084a8e47";
const ADMISSION: &str = include_str!("robinhood_held_role.sql");

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Failure {
    Settings,
    Archive,
    Fixture,
    Diverged,
    Storage,
}
impl Failure {
    pub const fn status(self) -> u8 {
        match self {
            Self::Settings => 2,
            _ => 1,
        }
    }
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Settings => "invalid fixture settings or command",
            Self::Archive => "compiled archive does not match the pinned observations",
            Self::Fixture => "disposable archive database not admitted",
            Self::Diverged => "held archive differs from the pinned observation set",
            Self::Storage => "held archive commit not confirmed",
        })
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum Report {
    Ready,
    Retained { stored: u64, replayed: u64 },
}
impl std::fmt::Display for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Ready => f.write_str("ready archiveRows=2"),
            Self::Retained { stored, replayed } => write!(f, "stored={stored} replayed={replayed}"),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Mode {
    Check,
    Persist,
}
fn mode(args: &[String]) -> Result<Mode, Failure> {
    match args {
        [arg] if arg == "--check" => Ok(Mode::Check),
        [arg] if arg == "--persist-archive" => Ok(Mode::Persist),
        _ => Err(Failure::Settings),
    }
}

fn pin(bytes: &[u8], expected: &str) -> bool {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    expected.len() == 64
        && Sha256::digest(bytes)
            .iter()
            .zip(expected.as_bytes().chunks_exact(2))
            .all(|(&byte, pair)| pair == [HEX[usize::from(byte >> 4)], HEX[usize::from(byte & 15)]])
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RetainedLog {
    address: String,
    topics: Vec<String>,
    data: String,
    block_number: u64,
    block_hash: String,
    block_timestamp: u64,
    transaction_hash: String,
    transaction_index: u32,
    log_index: u32,
}

fn pinned_rows(swaps: &[u8], logs: &[u8]) -> Result<[ArchiveObservation; 2], Failure> {
    if !pin(swaps, SWAPS_SHA) || !pin(logs, LOGS_SHA) {
        return Err(Failure::Archive);
    }
    let db: Value = serde_json::from_slice(swaps).map_err(|_| Failure::Archive)?;
    let abi: Value = serde_json::from_slice(logs).map_err(|_| Failure::Archive)?;
    let mut paired = Vec::with_capacity(2);
    for (i, j) in [(2, 8), (3, 9)] {
        let a = db.get(i).ok_or(Failure::Archive)?;
        let b = abi.get(j).ok_or(Failure::Archive)?;
        if a["variant"] != "v4" || b["variant"] != "v4" || b["chain"] != "eip155:4663" {
            return Err(Failure::Archive);
        }
        for key in [
            "address",
            "topics",
            "data",
            "blockNumber",
            "logIndex",
            "transactionHash",
        ] {
            if a["log"].get(key).is_none() || a["log"][key] != b["log"][key] {
                return Err(Failure::Archive);
            }
        }
        let l: RetainedLog =
            serde_json::from_value(a["log"].clone()).map_err(|_| Failure::Archive)?;
        paired.push(ArchiveLog {
            chain: CHAIN,
            emitter: l.address.parse().map_err(|_| Failure::Archive)?,
            topics: l
                .topics
                .iter()
                .map(|v| v.parse().map_err(|_| Failure::Archive))
                .collect::<Result<_, _>>()?,
            data: l.data.parse().map_err(|_| Failure::Archive)?,
            height: l.block_number,
            archive_block: l.block_hash.parse().map_err(|_| Failure::Archive)?,
            observed_at: l.block_timestamp,
            transaction: l.transaction_hash.parse().map_err(|_| Failure::Archive)?,
            transaction_index: l.transaction_index,
            event_index: l.log_index,
        });
    }
    observations(&paired)
        .map_err(|_| Failure::Archive)?
        .try_into()
        .map_err(|_| Failure::Archive)
}

fn payload(row: &ArchiveObservation) -> Value {
    json!({
        "timestamp":row.observed_at,"height":row.height,"transactionIndex":row.transaction_index,
        "transactionHash":row.transaction.to_string(),"sender":row.sender.to_string().to_ascii_lowercase(),
        "delta0":row.pool_delta0.to_string(),"delta1":row.pool_delta1.to_string(),
        "sqrtPriceX96":row.sqrt_price_x96.to_string(),"liquidity":row.liquidity.to_string(),
        "tick":row.tick,"feePpb":row.fee_ppb,"revision":row.event_revision.to_string(),
        "source":"repository_archive"
    })
}

async fn retained(
    tx: &mut Transaction<'_, Postgres>,
    rows: &[ArchiveObservation; 2],
) -> Result<Report, Failure> {
    let mut stored = 0;
    let expected = rows.each_ref().map(|row| payload(row).to_string());
    for (row, value) in rows.iter().zip(&expected) {
        stored += sqlx::query(
            "INSERT INTO held_archive.observation(chain,manager,pool,block_hash,ordinal,payload)
             VALUES($1,$2,$3,$4,$5,$6::text::jsonb)
             ON CONFLICT(chain,block_hash,ordinal) DO NOTHING",
        )
        .bind(i64::try_from(row.chain).map_err(|_| Failure::Archive)?)
        .bind(row.manager.as_slice())
        .bind(row.pool.as_slice())
        .bind(row.archive_block.as_slice())
        .bind(i64::from(row.event_ordinal))
        .bind(value)
        .execute(&mut **tx)
        .await
        .map_err(|_| Failure::Storage)?
        .rows_affected();
    }
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(&mut **tx)
        .await
        .map_err(|_| Failure::Storage)?;
    for (row, value) in rows.iter().zip(&expected) {
        let exact: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM held_archive.observation
             WHERE chain=$1 AND manager=$2 AND pool=$3 AND block_hash=$4 AND ordinal=$5
               AND payload=$6::text::jsonb)",
        )
        .bind(i64::try_from(row.chain).map_err(|_| Failure::Archive)?)
        .bind(row.manager.as_slice())
        .bind(row.pool.as_slice())
        .bind(row.archive_block.as_slice())
        .bind(i64::from(row.event_ordinal))
        .bind(value)
        .fetch_one(&mut **tx)
        .await
        .map_err(|_| Failure::Storage)?;
        if !exact {
            return Err(Failure::Diverged);
        }
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM (SELECT 1 FROM held_archive.observation LIMIT 3) r",
    )
    .fetch_one(&mut **tx)
    .await
    .map_err(|_| Failure::Storage)?;
    if count != 2 || stored > 2 {
        return Err(Failure::Diverged);
    }
    Ok(Report::Retained {
        stored,
        replayed: 2 - stored,
    })
}

fn settings() -> Result<(u16, String), Failure> {
    if env::vars_os().any(|(name, _)| name.as_encoded_bytes().starts_with(b"PG")) {
        return Err(Failure::Settings);
    }
    let port = env::var("INVICTUS_ROBINHOOD_ARCHIVE_PORT").map_err(|_| Failure::Settings)?;
    let port = port
        .parse::<u16>()
        .ok()
        .filter(|n| *n > 1024 && n.to_string() == port)
        .ok_or(Failure::Settings)?;
    let nonce = env::var("INVICTUS_ROBINHOOD_ARCHIVE_NONCE").map_err(|_| Failure::Settings)?;
    if nonce.len() != 32
        || !nonce
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Failure::Settings);
    }
    Ok((port, nonce))
}

pub async fn run() -> Result<Report, Failure> {
    let args = env::args_os()
        .skip(1)
        .map(|arg| arg.into_string().map_err(|_| Failure::Settings))
        .collect::<Result<Vec<_>, _>>()?;
    let mode = mode(&args)?;
    let (port, nonce) = settings()?;
    let rows = pinned_rows(SWAPS, LOGS)?;
    tokio::time::timeout(Duration::from_secs(8), async {
        let options = PgConnectOptions::new_without_pgpass()
            .host("127.0.0.1")
            .hostaddr(Ipv4Addr::LOCALHOST)
            .port(port)
            .database("invictus_archive_fixture")
            .username("archive_observer")
            .application_name("invictus-robinhood-held")
            .ssl_mode(PgSslMode::Disable);
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(2))
            .connect_with(options)
            .await
            .map_err(|_| Failure::Fixture)?;
        let mut tx = pool.begin().await.map_err(|_| Failure::Fixture)?;
        let isolation = match mode {
            Mode::Check => "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ ONLY",
            Mode::Persist => "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ WRITE",
        };
        sqlx::query(isolation)
            .execute(&mut *tx)
            .await
            .map_err(|_| Failure::Fixture)?;
        sqlx::raw_sql(
            "SET LOCAL search_path=pg_catalog,pg_temp; SET LOCAL row_security=off;
                       SET LOCAL statement_timeout='1500ms'; SET LOCAL lock_timeout='1000ms';",
        )
        .execute(&mut *tx)
        .await
        .map_err(|_| Failure::Fixture)?;
        let admitted: bool = sqlx::query_scalar(ADMISSION)
            .bind(nonce)
            .bind(i32::from(port))
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| Failure::Fixture)?;
        if !admitted {
            return Err(Failure::Fixture);
        }
        let report = match mode {
            Mode::Check => Report::Ready,
            Mode::Persist => retained(&mut tx, &rows).await?,
        };
        tx.commit().await.map_err(|_| Failure::Storage)?;
        Ok(report)
    })
    .await
    .map_err(|_| Failure::Storage)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admits_only_pinned_archive_bytes_and_the_two_observed_rows() {
        let rows = pinned_rows(SWAPS, LOGS).unwrap();
        assert_eq!(
            rows.map(|r| r.event_revision),
            [438497795641442310, 438497941670330368]
        );
        let mut changed = SWAPS.to_vec();
        changed.push(b'\n');
        assert_eq!(pinned_rows(&changed, LOGS), Err(Failure::Archive));
        assert_eq!(pinned_rows(SWAPS, SWAPS), Err(Failure::Archive));
    }

    #[test]
    fn process_has_no_generic_source_option() {
        assert_eq!(mode(&["--check".into()]), Ok(Mode::Check));
        assert_eq!(mode(&["--persist-archive".into()]), Ok(Mode::Persist));
        assert_eq!(mode(&[]), Err(Failure::Settings));
        assert_eq!(
            mode(&["--persist-archive".into(), "archive.json".into()]),
            Err(Failure::Settings)
        );
    }
}
