#![cfg(feature = "live-store")]

use alloy_primitives::address;
use invictus_indexer::{batch::*, fork::Block, process::seed, store::*};
use invictus_protocols::Int;
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::collections::BTreeMap;

const POOL: &str = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca";
const ACTIVE: u64 = 473_951_844_405_238_313;

#[tokio::test(flavor = "current_thread")]
#[ignore = "the API liquidity test supplies an isolated migrated Postgres database"]
async fn replay() {
    let url = std::env::var("INDEXER_TEST_CONTAINER").unwrap();
    let options: PgConnectOptions = url.parse().unwrap();
    let name = options.get_database().unwrap();
    assert!(
        matches!(options.get_host(), "localhost" | "127.0.0.1")
            && name.starts_with("t_")
            && name.len() == 34
            && name[2..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    let phase = std::env::var("DEPTH_PHASE").unwrap();
    if phase == "create" {
        seed(|key| (key == "DATABASE_URL").then(|| url.clone()))
            .await
            .unwrap();
    }
    let mut db = PgConnection::connect_with(&options.options([("role", "indexer")]))
        .await
        .unwrap();
    let chain = sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE caip2='eip155:4663'")
        .fetch_one(&mut db)
        .await
        .unwrap();
    let cursor = Cursor::take(&mut db, chain).await.unwrap();
    let loaded = load(&mut db, chain).await.unwrap();
    let height = match phase.as_str() {
        "create" | "restore" => 10,
        "mismatch" | "rewind" => 11,
        "match" => 12,
        _ => panic!("unexpected phase"),
    };
    let tip = Block {
        height,
        hash: [height as u8; 32],
    };
    if matches!(phase.as_str(), "rewind" | "restore") {
        rollback(&mut db, cursor, tip, &loaded.directory)
            .await
            .unwrap();
        return;
    }
    let event = |index, data| Event {
        pool: POOL.to_owned(),
        at: Position {
            height,
            index,
            block_hash: tip.hash,
            tx: tip.hash,
            tx_index: 0,
            time_ms: 1_798_596_000_000 + height * 1000,
        },
        data,
    };
    let state = |liquidity: u64| Tick {
        sqrt_price: Int::from(1) << 96,
        tick: 0,
        liquidity: liquidity.into(),
    };
    let mut events = vec![];
    if phase == "create" {
        assert!(loaded.directory.is_empty() && cursor.tip.is_none());
        let info = Registration {
            tokens: [
                Currency::Token(address!("0bd7d308f8e1639fab988df18a8011f41eacad73")),
                Currency::Token(address!("5fc5360d0400a0fd4f2af552add042d716f1d168")),
            ],
            tick_spacing: Some(1),
            hook: None,
            initial: Draft {
                fee_ppb: Some(100_000),
                ..Draft::default()
            },
        };
        events.push(event(0, Action::Register(Box::new(info))));
        events.push(event(1, Action::Initialize(state(0))));
        for (index, lower, upper, delta) in [(2, -1, 0, 7), (3, 0, 1, ACTIVE)] {
            events.push(event(
                index,
                Action::Liquidity(Change {
                    lower,
                    upper,
                    delta: delta.into(),
                }),
            ));
        }
    }
    events.push(event(
        4,
        Action::Swap(Trade {
            amounts: [1.into(), (-1).into()],
            sender: [1; 20].into(),
            market: Market::Tick(state(ACTIVE + u64::from(phase == "mismatch"))),
            fee: Fee::Pool,
        }),
    ));
    let batch = transform(loaded.drafts, events).unwrap();
    if !batch.registered.is_empty() {
        let factory = address!("1f7d7550b1b028f7571e69a784071f0205fd2efa");
        register(
            &mut db,
            cursor,
            &batch.registered,
            &BTreeMap::from([(POOL.into(), factory)]),
            &loaded.sources,
        )
        .await
        .unwrap();
    }
    let directory = load(&mut db, chain).await.unwrap().directory;
    flush(&mut db, cursor, tip, &batch, &directory, 4000)
        .await
        .unwrap();
}
