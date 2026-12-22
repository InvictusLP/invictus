use invictus_indexer::robinhood_archive::{
    ArchiveLog, ArchiveObservation, CHAIN, Refusal, observations,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    PgPool, Postgres, Transaction,
    postgres::{PgConnectOptions, PgSslMode},
};
use std::{net::Ipv4Addr, time::Duration};

const DB_ARCHIVE: &str =
    include_str!("../../../../packages/db/tests/fixtures/robinhood-swaps.json");
const ABI_ARCHIVE: &str =
    include_str!("../../../../packages/protocols/tests/fixtures/uniswap-logs.json");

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

fn fixture() -> Vec<ArchiveLog> {
    let db: Value = serde_json::from_str(DB_ARCHIVE).unwrap();
    let abi: Value = serde_json::from_str(ABI_ARCHIVE).unwrap();
    [(2, 8), (3, 9)]
        .into_iter()
        .map(|(i, j)| {
            let (a, b) = (&db[i], &abi[j]);
            assert_eq!(a["variant"], "v4");
            assert_eq!(b["variant"], "v4");
            assert_eq!(b["chain"], "eip155:4663");
            for key in [
                "address",
                "topics",
                "data",
                "blockNumber",
                "logIndex",
                "transactionHash",
            ] {
                assert_eq!(a["log"][key], b["log"][key], "{key}");
            }
            let l: RetainedLog = serde_json::from_value(a["log"].clone()).unwrap();
            ArchiveLog {
                chain: CHAIN,
                emitter: l.address.parse().unwrap(),
                topics: l.topics.into_iter().map(|t| t.parse().unwrap()).collect(),
                data: l.data.parse().unwrap(),
                height: l.block_number,
                archive_block: l.block_hash.parse().unwrap(),
                observed_at: l.block_timestamp,
                transaction: l.transaction_hash.parse().unwrap(),
                transaction_index: l.transaction_index,
                event_index: l.log_index,
            }
        })
        .collect()
}

#[test]
fn exact_archive_pool_deltas_and_metadata() {
    let logs = fixture();
    let [a, b]: [ArchiveObservation; 2] = observations(&logs).unwrap().try_into().unwrap();
    assert_eq!(
        (a.height, b.height, a.observed_at, b.observed_at),
        (102095724, 102095758, 1793401261, 1793401265)
    );
    assert_eq!(
        (
            a.transaction_index,
            b.transaction_index,
            a.event_ordinal,
            b.event_ordinal
        ),
        (3, 1, 7, 1)
    );
    assert_eq!(
        (a.event_revision, b.event_revision),
        (438497795641442310, 438497941670330368)
    );
    assert_eq!(
        (a.pool_delta0.to_string(), a.pool_delta1.to_string()),
        (
            "-8987942844884957".into(),
            "330009793746188872000000".into()
        )
    );
    assert_eq!(
        (b.pool_delta0.to_string(), b.pool_delta1.to_string()),
        (
            "4950000000000000".into(),
            "-188539613990681652415304".into()
        )
    );
    assert_eq!(
        (a.tick, b.tick, a.fee_ppb, b.fee_ppb),
        (174200, 174561, 125000, 125000)
    );
    assert_eq!(
        a.sqrt_price_x96.to_string(),
        "480179878282746431635130836328526"
    );
    assert_eq!(
        b.sqrt_price_x96.to_string(),
        "488921463426868237990666032693280"
    );
    assert_eq!(a.liquidity, b.liquidity);
    assert_eq!(a.liquidity, 100000088127620690885293);
}

#[test]
fn rejects_wrong_chain_pool_emitter_and_archive_order() {
    let logs = fixture();
    let mut altered = logs.clone();
    altered[0].chain = 5042;
    assert_eq!(observations(&altered), Err(Refusal::WrongLane));
    let mut altered = logs.clone();
    let db: Value = serde_json::from_str(DB_ARCHIVE).unwrap();
    let other = db
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["variant"] == "v4" && r["log"]["topics"][1] != db[2]["log"]["topics"][1])
        .unwrap();
    altered[1].topics[1] = other["log"]["topics"][1].as_str().unwrap().parse().unwrap();
    assert_eq!(observations(&altered), Err(Refusal::WrongLane));
    let mut altered = logs.clone();
    altered[0].emitter = Default::default();
    assert_eq!(observations(&altered), Err(Refusal::WrongLane));
    let mut altered = logs.clone();
    altered.swap(0, 1);
    assert_eq!(observations(&altered), Err(Refusal::OutOfOrder));
    let mut altered = logs.clone();
    altered[1] = altered[0].clone();
    assert_eq!(observations(&altered), Err(Refusal::OutOfOrder));
    let mut altered = logs;
    altered[1].archive_block = Default::default();
    assert_eq!(observations(&altered), Err(Refusal::InvalidMetadata));
}

#[test]
fn rejects_noncanonical_padding_and_payload_size() {
    let logs = fixture();
    for (byte, value) in [(0, 1), (32, 0), (128, 0xff)] {
        let mut changed = logs.clone();
        let mut data = changed[0].data.to_vec();
        data[byte] = value;
        changed[0].data = data.into();
        assert_eq!(observations(&changed), Err(Refusal::InvalidAbi), "{byte}");
    }
    let mut changed = logs.clone();
    changed[0].data = changed[0].data.slice(..191);
    assert_eq!(observations(&changed), Err(Refusal::InvalidAbi));
    let mut changed = logs;
    changed[0].topics.push(Default::default());
    assert_eq!(observations(&changed), Err(Refusal::InvalidAbi));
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

async fn put(
    tx: &mut Transaction<'_, Postgres>,
    rows: &[ArchiveObservation],
) -> Result<(), &'static str> {
    for row in rows {
        let stored = payload(row).to_string();
        let key = (
            i64::try_from(row.chain).map_err(|_| "chain")?,
            i64::from(row.event_ordinal),
        );
        sqlx::query(
            "INSERT INTO held_archive.observation(chain,manager,pool,block_hash,ordinal,payload)
          VALUES($1,$2,$3,$4,$5,$6::text::jsonb) ON CONFLICT DO NOTHING",
        )
        .bind(key.0)
        .bind(row.manager.as_slice())
        .bind(row.pool.as_slice())
        .bind(row.archive_block.as_slice())
        .bind(key.1)
        .bind(&stored)
        .execute(&mut **tx)
        .await
        .map_err(|_| "storage insert")?;
        let exact: bool = sqlx::query_scalar(
            "SELECT payload=$6::text::jsonb FROM held_archive.observation
             WHERE chain=$1 AND manager=$2 AND pool=$3 AND block_hash=$4 AND ordinal=$5",
        )
        .bind(key.0)
        .bind(row.manager.as_slice())
        .bind(row.pool.as_slice())
        .bind(row.archive_block.as_slice())
        .bind(key.1)
        .bind(&stored)
        .fetch_one(&mut **tx)
        .await
        .map_err(|_| "storage read back")?;
        if !exact {
            return Err("divergent replay");
        }
    }
    Ok(())
}

#[tokio::test]
#[ignore = "opt-in local disposable PostgreSQL 17.12"]
async fn two_archived_observations_are_durable_never_a_canonical_range() {
    let port = std::env::var("INVICTUS_ROBINHOOD_ARCHIVE_PORT")
        .unwrap()
        .parse::<u16>()
        .unwrap();
    let nonce = std::env::var("INVICTUS_ROBINHOOD_ARCHIVE_NONCE").unwrap();
    assert!(port > 1024 && nonce.len() == 32);
    let open = || {
        PgPool::connect_with(
            PgConnectOptions::new_without_pgpass()
                .host("127.0.0.1")
                .hostaddr(Ipv4Addr::LOCALHOST)
                .port(port)
                .database("invictus_archive_fixture")
                .username("archive_observer")
                .ssl_mode(PgSslMode::Disable),
        )
    };
    let pool = tokio::time::timeout(Duration::from_secs(3), open())
        .await
        .unwrap()
        .unwrap();
    let good: bool=sqlx::query_scalar("SELECT current_setting('invictus.robinhood_fixture',true)=$1
      AND current_database()='invictus_archive_fixture' AND current_user='archive_observer'
      AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls))
      AND host(inet_server_addr())='127.0.0.1' AND inet_server_port()=$2
      AND current_setting('server_version_num')='170012'")
       .bind(&nonce).bind(i32::from(port)).fetch_one(&pool).await.unwrap();
    assert!(good);
    let rows = observations(&fixture()).unwrap();
    let mut tx = pool.begin().await.unwrap();
    put(&mut tx, &rows[1..]).await.unwrap();
    tx.commit().await.unwrap();

    // New first row and a divergent retry of the second must leave no partial insert behind.
    let mut mutated = rows.clone();
    mutated[1].pool_delta0 = Default::default();
    // Deliberate disposable mismatch injection, not a second admitted event.
    let mut tx = pool.begin().await.unwrap();
    assert_eq!(put(&mut tx, &mutated).await, Err("divergent replay"));
    tx.rollback().await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM held_archive.observation")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
    let mut tx = pool.begin().await.unwrap();
    put(&mut tx, &rows).await.unwrap();
    tx.commit().await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    put(&mut tx, &rows).await.unwrap();
    tx.commit().await.unwrap();
    pool.close().await;
    let reader = tokio::time::timeout(Duration::from_secs(3), open())
        .await
        .unwrap()
        .unwrap();
    let values: Vec<(i64, String, i64, String)> = sqlx::query_as(
        "SELECT chain,encode(block_hash,'hex'),ordinal,payload::text FROM held_archive.observation
       ORDER BY (payload->>'revision')::numeric",
    )
    .fetch_all(&reader)
    .await
    .unwrap();
    assert_eq!(values.len(), 2);
    for ((chain, block, ordinal, saved), want) in values.into_iter().zip(&rows) {
        assert_eq!(chain, 4663);
        assert_eq!(format!("0x{block}"), want.archive_block.to_string());
        assert_eq!(ordinal, i64::from(want.event_ordinal));
        assert_eq!(
            serde_json::from_str::<Value>(&saved).unwrap(),
            payload(want)
        );
    }
    let gated: bool = sqlx::query_scalar(
        "SELECT NOT has_schema_privilege(current_user,'market','USAGE')
              AND NOT has_schema_privilege(current_user,'chain','USAGE')
              AND NOT has_schema_privilege(current_user,'outbox','USAGE')",
    )
    .fetch_one(&reader)
    .await
    .unwrap();
    assert!(gated);
    reader.close().await;
}
