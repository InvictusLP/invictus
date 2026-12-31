#![cfg(feature = "live-store")]

use alloy_primitives::Address;
use invictus_indexer::{
    batch::{Currency, Draft, Event, Position, Registration},
    store::{Cursor, load, register},
};
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::collections::BTreeMap;

#[tokio::test(flavor = "current_thread")]
#[ignore = "the API orientation test supplies an isolated migrated Postgres database"]
async fn discover() {
    let options: PgConnectOptions = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse()
        .unwrap();
    let name = options.get_database().unwrap();
    assert!(
        matches!(options.get_host(), "localhost" | "127.0.0.1")
            && name.starts_with("t_")
            && name.len() == 34
            && name[2..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    let mut db = PgConnection::connect_with(&options.options([("role", "indexer")]))
        .await
        .unwrap();
    let cursor = Cursor::take(&mut db, 1).await.unwrap();
    let sources = load(&mut db, 1).await.unwrap().sources;
    let pool = format!("0x{}", "40".repeat(20));
    let creators = BTreeMap::from([(pool.clone(), Address::repeat_byte(0x55))]);
    let events = [Event {
        pool,
        at: Position {
            height: 10,
            index: 0,
            block_hash: [1; 32],
            tx: [2; 32],
            tx_index: 0,
            time_ms: 1_790_000_000_000,
        },
        data: Registration {
            tokens: [1, 0xfe].map(|byte| Currency::Token(Address::repeat_byte(byte))),
            tick_spacing: None,
            hook: None,
            initial: Draft {
                fee_ppb: Some(3_000_000),
                ..Draft::default()
            },
        },
    }];
    for _ in 0..2 {
        register(&mut db, cursor, &events, &creators, &sources)
            .await
            .unwrap();
    }
}
