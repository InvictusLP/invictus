#![cfg(feature = "live-store")]
use invictus_carbon_events::Int;
use invictus_indexer::{batch::*, candles::Scale, fork::Block, store::*};
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::collections::BTreeMap;
#[path = "sim/auditor.rs"]
mod auditor;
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
    let older = swap(1799999800, 3);
    let snapshot = load(&mut db, 7).await.unwrap();
    let factory = *snapshot
        .sources
        .iter()
        .find(|(_, role)| role.as_str() == "uniswap/v3/factory")
        .unwrap()
        .0;
    let key = "0x00000000000000000000000000000000000000a2".to_owned();
    let created = [Event {
        pool: key.clone(),
        at: older.at.clone(),
        data: Registration {
            tokens: [
                Currency::Token([0x33; 20].into()),
                Currency::Token([0x44; 20].into()),
            ],
            tick_spacing: Some(60),
            hook: None,
            initial: Draft {
                fee_ppb: Some(3000000),
                ..Default::default()
            },
        },
    }];
    let creators = BTreeMap::from([(key.clone(), factory)]);
    for _ in 0..2 {
        register(&mut db, start, &created, &creators, &snapshot.sources)
            .await
            .unwrap();
        assert!(load(&mut db, 7).await.unwrap().directory.contains_key(&key));
    }
    let (recorded_directory, recorded_batch, recorded_tip) = recorded();
    let start = flush(
        &mut db,
        start,
        recorded_tip,
        &recorded_batch,
        &recorded_directory,
        64,
    )
    .await
    .unwrap();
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
    let change = |e: &Event<Action>, index, delta: i32| Event {
        pool: e.pool.clone(),
        at: Position {
            index,
            ..e.at.clone()
        },
        data: Action::Liquidity(Change {
            lower: -60,
            upper: 60,
            delta: delta.into(),
        }),
    };
    let batch = transform(
        loaded.clone(),
        vec![
            change(&first, 0, 20),
            change(&second, 1, -10),
            second,
            first,
            older,
        ],
    )
    .unwrap();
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
    let port: u16 = std::env::var("INDEXER_REDIS_CONTAINER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let timeout = std::time::Duration::from_secs(5);
    let socket =
        std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), timeout).unwrap();
    socket.set_read_timeout(Some(timeout)).unwrap();
    socket.set_write_timeout(Some(timeout)).unwrap();
    let mut redis = invictus_indexer::redis::Redis::new(socket);
    let settings = invictus_indexer::publish::Settings {
        env: "local",
        length: 100,
        ttl: 600.try_into().unwrap(),
        concurrency: 2.try_into().unwrap(),
    };
    for _ in 0..2 {
        publish_batch(&mut db, &directory, &batch, &settings, &mut redis)
            .await
            .unwrap();
    }
    use invictus_indexer::publish::Port;
    assert_eq!(
        redis
            .pipeline(&[vec!["XLEN".into(), "local:swaps:1".into()]])
            .unwrap(),
        vec![Some("3".to_owned())]
    );
    let (rolled, ids) = rollback(&mut db, replay, fork, &directory).await.unwrap();
    assert_eq!(ids, [1]);
    struct Offline;
    impl Port for Offline {
        fn pipeline(&mut self, _: &[Vec<String>]) -> Result<Vec<Option<String>>, &'static str> {
            Err("offline")
        }
    }
    assert!(
        reconcile(&mut db, rolled, 64, &settings, &mut Offline)
            .await
            .is_err()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM market.pool_invalidations WHERE chain_no=7"
        )
        .fetch_one(&mut db)
        .await
        .unwrap(),
        1
    );
    assert_eq!(
        reconcile(&mut db, rolled, 64, &settings, &mut redis)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM market.pool_invalidations WHERE chain_no=7"
        )
        .fetch_one(&mut db)
        .await
        .unwrap(),
        0
    );
    b.release(&mut db).await.unwrap();
    auditor::replay(&mut db, fork).await;
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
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
#[derive(serde::Deserialize)]
struct Record {
    variant: String,
    log: Raw,
}

fn recorded() -> (Directory, Batch, Block) {
    use alloy_primitives::{Address, hex};
    use invictus_indexer::{adapters::decode, evm::Log};
    let rows: Vec<Record> = serde_json::from_str(include_str!(
        "../../../../packages/db/tests/fixtures/robinhood-swaps.json"
    ))
    .unwrap();
    let mut directory = Directory::new();
    let mut sources = BTreeMap::new();
    let mut logs = vec![];
    for Record { variant, log } in rows {
        let emitter = log.address.parse::<Address>().unwrap();
        let (pool, source) = match variant.as_str() {
            "v3" => (log.address, "uniswap/v3/pool"),
            "v4" => (
                format!("{}:{}", log.address, log.topics[1]),
                "uniswap/v4/poolManager",
            ),
            _ => panic!("unexpected recorded variant"),
        };
        sources.insert(emitter, source.to_owned());
        let id = i64::try_from(directory.len()).unwrap() + 2;
        directory.entry(pool).or_insert(Pool {
            id,
            scale: Some(Scale {
                decimals: [18, 6],
                by_amounts: false,
                bin_step: None,
            }),
        });
        logs.push(Log {
            emitter,
            topics: log
                .topics
                .into_iter()
                .map(|s| hex::decode_to_array(s).unwrap())
                .collect(),
            data: hex::decode(log.data).unwrap(),
            at: Position {
                height: log.block_number,
                index: log.log_index,
                block_hash: hex::decode_to_array(log.block_hash).unwrap(),
                tx: hex::decode_to_array(log.transaction_hash).unwrap(),
                tx_index: log.transaction_index,
                time_ms: log.block_timestamp * 1000,
            },
        });
    }
    let count = logs.len();
    let decoded = decode(sources, logs, &BTreeMap::new()).unwrap();
    assert!(decoded.quarantine.is_empty());
    let loaded = directory
        .keys()
        .map(|k| (k.clone(), Draft::default()))
        .collect();
    let batch = transform(loaded, decoded.events).unwrap();
    assert_eq!(batch.swaps.len(), count);
    let p = &batch.swaps.last().unwrap().at;
    let tip = Block {
        height: p.height,
        hash: p.block_hash,
    };
    (directory, batch, tip)
}
#[test]
fn recorded_swaps() {
    let (_, batch, _) = recorded();
    assert_eq!(batch.swaps.len(), 4);
}
