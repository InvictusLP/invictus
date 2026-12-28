#![cfg(feature = "solana-clmm-rpc")]

use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_indexer::solana_clmm_rpc::{BlockRequest, ReportedBlock, inspect_response};
use serde_json::{Value, json};
use sqlx::{
    Connection, PgConnection,
    postgres::{PgConnectOptions, PgSslMode},
};
use std::{env, path::Path};

const CHAIN: i16 = 103; // Fixture scope only.
const REV: i16 = 2;
const SLOT: u64 = 466_867_901;
const PREVIOUS: [u8; 32] = [23; 32];
const HASH: [u8; 32] = [17; 32];

fn block(
    slot: u64,
    block_hash: [u8; 32],
    parent: (u64, [u8; 32]),
    second_pool: u8,
) -> ReportedBlock {
    let trace: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let trace = trace
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["variant"] == "clmm")
        .unwrap();
    let mut logs: Vec<String> = serde_json::from_value(trace["logs"].clone()).unwrap();
    let mut second = STANDARD
        .decode(logs[44].strip_prefix("Program data: ").unwrap())
        .unwrap();
    second[8..40].fill(second_pool);
    second[136..144].copy_from_slice(&77u64.to_le_bytes());
    logs.insert(45, format!("Program data: {}", STANDARD.encode(second)));
    let request = BlockRequest { id: 1, slot };
    let body = json!({"jsonrpc":"2.0","id":1,"result":{
        "blockhash":bs58::encode(block_hash).into_string(),
        "previousBlockhash":bs58::encode(parent.1).into_string(),
        "blockTime":trace["blockTime"].as_i64().unwrap() + i64::try_from(slot-SLOT).unwrap(),
        "parentSlot":parent.0,
        "transactions":[
            {"version":"legacy","transaction":{"signatures":[bs58::encode([42;64]).into_string()],
                "message":{"instructions":[]}}, "meta":{"err":"AccountNotFound"}},
            {"version":0,"transaction":{"signatures":[trace["signature"]],
                "message":{"instructions":[{"programIdIndex":0,"accounts":[],"data":""}]}},
                "meta":{"err":null,"logMessages":logs}}
        ]
    }});
    inspect_response(request, &serde_json::to_vec(&body).unwrap()).unwrap()
}

#[derive(Debug, PartialEq, Eq, sqlx::FromRow)]
struct SwapRow {
    block_hash: Vec<u8>,
    tx_hash: Vec<u8>,
    event_ordinal: i32,
    tx_index: i32,
    event_index: i32,
    pool_id: i64,
    amount0: String,
    amount1: String,
    sqrt_price: Option<String>,
    decoder_rev: i16,
    exact_time: bool,
    extras_empty: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Inserted,
    Replay,
    Held,
}

async fn slot_rows(conn: &mut PgConnection, slot: i64, time: i64) -> sqlx::Result<Vec<SwapRow>> {
    sqlx::query_as(
        "SELECT block_hash::bytea,tx_hash::bytea,event_ordinal,tx_index,event_index,pool_id, \
         amount0::text,amount1::text,sqrt_price::text,decoder_rev, \
         block_time=to_timestamp($3::bigint::double precision) AS exact_time, \
         (tick IS NULL AND liquidity IS NULL AND active_bin_id IS NULL AND reserve0 IS NULL \
          AND reserve1 IS NULL AND fee_ppb IS NULL AND sender IS NULL) AS extras_empty \
         FROM market.swaps WHERE chain_no=$1 AND block_number=$2 \
         ORDER BY tx_index,event_index,event_ordinal",
    )
    .bind(CHAIN)
    .bind(slot)
    .bind(time)
    .fetch_all(conn)
    .await
}

async fn checkpoint(conn: &mut PgConnection) -> sqlx::Result<(i64, Vec<u8>)> {
    sqlx::query_as("SELECT slot,block_hash::bytea FROM clmm_fixture.checkpoint WHERE chain_no=$1")
        .bind(CHAIN)
        .fetch_one(conn)
        .await
}

// Intentionally test-only. Matching the fixture's independently expected hash
// is not a live canonicality witness. This blanket fixture lock is not a deployment recipe.
async fn persist_fixture(
    conn: &mut PgConnection,
    block: &ReportedBlock,
    witness: [u8; 32],
) -> sqlx::Result<Outcome> {
    let (Ok(slot), Ok(parent)) = (i64::try_from(block.slot), i64::try_from(block.parent_slot))
    else {
        return Ok(Outcome::Held);
    };
    if block.block_hash != witness || block.swaps.is_empty() {
        return Ok(Outcome::Held);
    }
    let mut tx = conn.begin().await?;
    sqlx::query("LOCK TABLE market.swaps IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let (last, last_hash) = checkpoint(&mut tx).await?;
    let replay = last == slot && last_hash == block.block_hash;
    if !replay && !(last == parent && last_hash == block.previous_block_hash) {
        tx.rollback().await?;
        return Ok(Outcome::Held);
    }
    let existing = slot_rows(&mut tx, slot, block.unix_seconds).await?;
    if !replay && !existing.is_empty() {
        // No silent adoption of rows from older decoders (including ordinal zero).
        tx.rollback().await?;
        return Ok(Outcome::Held);
    }
    let mut expected = Vec::new();
    for swap in &block.swaps {
        let pool_id = sqlx::query_scalar::<_, i64>(
            "SELECT pool_id FROM market.pools WHERE chain_no=$1 AND address=$2",
        )
        .bind(CHAIN)
        .bind(swap.pool.as_slice())
        .fetch_optional(&mut *tx)
        .await?;
        let Some(pool_id) = pool_id else {
            tx.rollback().await?;
            return Ok(Outcome::Held);
        };
        let row = SwapRow {
            block_hash: block.block_hash.to_vec(),
            tx_hash: swap.position.signature.to_vec(),
            event_ordinal: swap.position.event_ordinal,
            tx_index: swap.position.transaction_index,
            event_index: swap.position.log_index,
            pool_id,
            amount0: swap.amount0.to_string(),
            amount1: swap.amount1.to_string(),
            sqrt_price: Some(swap.sqrt_price_x96.to_string()),
            decoder_rev: REV,
            exact_time: true,
            extras_empty: true,
        };
        if !replay {
            sqlx::query(
                "INSERT INTO market.swaps(chain_no,block_time,block_hash,tx_hash,event_ordinal, \
                 block_number,tx_index,event_index,pool_id,amount0,amount1,sqrt_price,decoder_rev) \
                 VALUES($1,to_timestamp($2::bigint::double precision),$3,$4,$5,$6,$7,$8,$9, \
                 $10::text::numeric,$11::text::numeric,$12::text::numeric,$13)",
            )
            .bind(CHAIN)
            .bind(block.unix_seconds)
            .bind(&row.block_hash)
            .bind(&row.tx_hash)
            .bind(row.event_ordinal)
            .bind(slot)
            .bind(row.tx_index)
            .bind(row.event_index)
            .bind(pool_id)
            .bind(&row.amount0)
            .bind(&row.amount1)
            .bind(&row.sqrt_price)
            .bind(REV)
            .execute(&mut *tx)
            .await?;
        }
        expected.push(row);
    }
    if replay {
        tx.rollback().await?;
        return Ok(if existing == expected {
            Outcome::Replay
        } else {
            Outcome::Held
        });
    }
    sqlx::query("UPDATE clmm_fixture.checkpoint SET slot=$2,block_hash=$3 WHERE chain_no=$1")
        .bind(CHAIN)
        .bind(slot)
        .bind(block.block_hash.as_slice())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Outcome::Inserted)
}

async fn assert_persisted(conn: &mut PgConnection, block: &ReportedBlock) {
    let rows = slot_rows(conn, SLOT as i64, block.unix_seconds)
        .await
        .unwrap();
    let [a, b] = rows.as_slice() else {
        panic!("expected separate persisted swaps")
    };
    assert_eq!(
        (a.tx_index, a.event_index, a.event_ordinal, a.pool_id),
        (1, 44, 45, 1)
    );
    assert_eq!(
        (b.tx_index, b.event_index, b.event_ordinal, b.pool_id),
        (1, 45, 46, 2)
    );
    assert_eq!(a.tx_hash, b.tx_hash);
    assert_eq!(
        (&*a.amount0, &*a.amount1, &*b.amount0),
        ("-215618639", "19250000", "-77")
    );
    assert_eq!(
        a.sqrt_price.as_deref(),
        Some("23668190001663789614365671424")
    );
    assert_eq!(
        checkpoint(conn).await.unwrap(),
        (SLOT as i64, HASH.to_vec())
    );
}

#[tokio::test]
#[ignore = "explicit opt-in; isolated fresh loopback PostgreSQL and random database only"]
async fn block_to_swap_rows_replays_and_survives_restart() {
    let root = env::var("INVICTUS_CLMM_PG_ROOT").unwrap();
    let name = Path::new(&root).file_name().unwrap().to_str().unwrap();
    let suffix = name.strip_prefix("clmm-pg.").unwrap();
    assert_eq!(suffix.len(), 8);
    assert!(suffix.bytes().all(|b| b.is_ascii_alphanumeric()));
    assert!(Path::new(&root).is_absolute());
    let database = format!("invictus_clmm_{}", suffix.to_ascii_lowercase());
    let options = PgConnectOptions::new()
        .host("127.0.0.1")
        .port(env::var("INVICTUS_CLMM_PG_PORT").unwrap().parse().unwrap())
        .ssl_mode(PgSslMode::Disable)
        .username(&env::var("INVICTUS_CLMM_PG_USER").unwrap())
        .database(&database);
    let mut conn = PgConnection::connect_with(&options).await.unwrap();
    let actual: (String, String, bool) = sqlx::query_as(
        "SELECT current_database(),current_setting('data_directory'),inet_server_addr() = inet '127.0.0.1'",
    )
    .fetch_one(&mut conn)
    .await
    .unwrap();
    assert_eq!(actual, (database, format!("{root}/data"), true));
    let initial = block(SLOT, HASH, (SLOT - 2, PREVIOUS), 41);
    assert_eq!(initial.swaps.len(), 2);

    let phase = env::var("INVICTUS_CLMM_PG_PHASE").unwrap();
    if phase == "read" {
        assert_persisted(&mut conn, &initial).await;
        assert_eq!(
            persist_fixture(&mut conn, &initial, HASH).await.unwrap(),
            Outcome::Replay
        );
        return;
    }
    assert_eq!(phase, "write");
    sqlx::raw_sql(include_str!("fixtures/solana-clmm-postgres.sql"))
        .execute(&mut conn)
        .await
        .unwrap();
    let baseline = (SLOT - 2) as i64;
    sqlx::query("INSERT INTO clmm_fixture.checkpoint VALUES ($1,$2,$3)")
        .bind(CHAIN)
        .bind(baseline)
        .bind(PREVIOUS.as_slice())
        .execute(&mut conn)
        .await
        .unwrap();
    for (index, swap) in initial.swaps.iter().enumerate() {
        sqlx::query("INSERT INTO market.pools VALUES ($1,$2,$3)")
            .bind(index as i64 + 1)
            .bind(CHAIN)
            .bind(swap.pool.as_slice())
            .execute(&mut conn)
            .await
            .unwrap();
    }
    assert_eq!(
        persist_fixture(&mut conn, &initial, [99; 32])
            .await
            .unwrap(),
        Outcome::Held
    );
    sqlx::query("INSERT INTO market.swaps(chain_no,block_time,block_hash,tx_hash,event_ordinal, \
                 block_number,tx_index,event_index,pool_id,amount0,amount1,decoder_rev) \
                 VALUES ($1,to_timestamp($2::bigint::double precision),$3,$4,0,$5,0,44,1,-215618639,19250000,1)")
        .bind(CHAIN).bind(initial.unix_seconds).bind(HASH.as_slice())
        .bind(initial.swaps[0].position.signature.as_slice()).bind(SLOT as i64).execute(&mut conn).await.unwrap();
    assert_eq!(
        persist_fixture(&mut conn, &initial, HASH).await.unwrap(),
        Outcome::Held
    );
    let legacy = slot_rows(&mut conn, SLOT as i64, initial.unix_seconds)
        .await
        .unwrap();
    assert_eq!(legacy.len(), 1);
    assert_eq!(legacy[0].event_ordinal, 0);
    assert_eq!(
        checkpoint(&mut conn).await.unwrap(),
        (baseline, PREVIOUS.to_vec())
    );
    sqlx::query("DELETE FROM market.swaps WHERE chain_no=$1 AND event_ordinal=0")
        .bind(CHAIN)
        .execute(&mut conn)
        .await
        .unwrap();
    let mut second = PgConnection::connect_with(&options).await.unwrap();
    let (a, b) = tokio::join!(
        persist_fixture(&mut conn, &initial, HASH),
        persist_fixture(&mut second, &initial, HASH)
    );
    assert!(matches!(
        (a.unwrap(), b.unwrap()),
        (Outcome::Inserted, Outcome::Replay) | (Outcome::Replay, Outcome::Inserted)
    ));
    assert_eq!(
        persist_fixture(&mut conn, &initial, HASH).await.unwrap(),
        Outcome::Replay
    );
    let mut conflict = block(SLOT, HASH, (SLOT - 2, PREVIOUS), 41);
    conflict.swaps[1].amount0 -= 1;
    assert_eq!(
        persist_fixture(&mut conn, &conflict, HASH).await.unwrap(),
        Outcome::Held
    );

    let pending = block(SLOT + 1, [19; 32], (SLOT, HASH), 77);
    assert_eq!(
        persist_fixture(&mut conn, &pending, [19; 32])
            .await
            .unwrap(),
        Outcome::Held
    );
    assert!(
        slot_rows(&mut conn, (SLOT + 1) as i64, pending.unix_seconds)
            .await
            .unwrap()
            .is_empty()
    );
    assert_persisted(&mut conn, &initial).await;
}
