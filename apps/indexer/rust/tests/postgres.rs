#![cfg(feature = "live-store")]
use invictus_carbon_events::Int;
use invictus_indexer::{batch::*, candles::Scale, fork::Block, store::*};
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::collections::BTreeMap;
fn hash(n: u64) -> [u8; 32] {
    let mut h = [0; 32];
    h[24..].copy_from_slice(&n.to_be_bytes());
    h
}
fn swap(time: u64, n: u32) -> Event<Action> {
    let height = time / 2;
    let mut sender = [0; 20];
    sender[19] = 0xcc;
    let amount = Int::from(n) * 10u32;
    Event {
        pool: "pool".into(),
        at: Position {
            height,
            index: n,
            block_hash: hash(height),
            tx: hash(u64::from(n) + 1),
            tx_index: 0,
            time_ms: time * 1000,
        },
        data: Action::Swap(Trade {
            amounts: [amount.clone(), -amount * 3u32],
            sender: sender.into(),
            fee: Fee::Pool,
            market: Market::Tick(Tick {
                sqrt_price: Int::from(n) << 96,
                tick: 0,
                liquidity: 1000000.into(),
            }),
        }),
    }
}
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn transaction() {
    let url = std::env::var("INDEXER_TEST_CONTAINER").unwrap();
    let config = url
        .parse::<PgConnectOptions>()
        .unwrap_or_else(|_| panic!("invalid test configuration"));
    assert!(matches!(config.get_host(), "localhost" | "127.0.0.1"));
    let name = config.get_database().unwrap();
    assert!(
        name.starts_with("indexer_")
            && name.len() == 40
            && name[8..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    let mut db = PgConnection::connect_with(&config.options([("role", "indexer")]))
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_user::text")
            .fetch_one(&mut db)
            .await
            .unwrap(),
        "indexer"
    );
    let a = Lease {
        scope: "robinhood",
        holder: "first",
    };
    let b = Lease {
        scope: "robinhood",
        holder: "second",
    };
    let ttl = 15000.try_into().unwrap();
    assert!(a.acquire(&mut db, ttl).await.unwrap());
    assert!(!b.acquire(&mut db, ttl).await.unwrap());
    assert!(a.renew(&mut db, ttl).await.unwrap());
    let stale = Cursor::take(&mut db, 7).await.unwrap();
    a.release(&mut db).await.unwrap();
    assert!(b.acquire(&mut db, ttl).await.unwrap());
    assert!(!a.renew(&mut db, ttl).await.unwrap());
    let start = Cursor::take(&mut db, 7).await.unwrap();
    let loaded = BTreeMap::from([(
        "pool".into(),
        Draft {
            fee_ppb: Some(3000000),
            ..Default::default()
        },
    )]);
    let directory = Directory::from([(
        "pool".into(),
        Pool {
            id: 1,
            scale: Some(Scale {
                decimals: [18, 6],
                by_amounts: false,
                bin_step: None,
            }),
        },
    )]);
    let first = swap(1800000030, 1);
    let second = swap(1800000050, 2);
    let point = |e: &Event<Action>| Block {
        height: e.at.height,
        hash: e.at.block_hash,
    };
    let (fork, tip) = (point(&first), point(&second));
    let batch = transform(loaded.clone(), vec![second, first]).unwrap();
    assert!(matches!(
        flush(&mut db, stale, tip, &batch, &directory, 64).await,
        Err(Error::Cas)
    ));
    let cp = flush(&mut db, start, tip, &batch, &directory, 64)
        .await
        .unwrap();
    assert!(matches!(
        flush(&mut db, start, tip, &batch, &directory, 64).await,
        Err(Error::Cas)
    ));
    let replay = flush(&mut db, cp, tip, &batch, &directory, 64)
        .await
        .unwrap();
    let mut bad = swap(1800000052, 3);
    bad.at.index = u32::MAX;
    let bad_tip = point(&bad);
    let bad = transform(loaded, vec![bad]).unwrap();
    assert!(matches!(
        flush(&mut db, replay, bad_tip, &bad, &directory, 64).await,
        Err(Error::Database(_))
    ));
    // A failed insert after CAS must leave its expected revision usable.
    let (_, ids) = rollback(&mut db, replay, fork, &directory).await.unwrap();
    assert_eq!(ids, [1]);
    b.release(&mut db).await.unwrap();
}
