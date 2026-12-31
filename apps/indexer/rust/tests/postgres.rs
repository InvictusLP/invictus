#![cfg(feature = "live-store")]
use invictus_indexer::{batch::*, candles::Scale, fork::Block, store::*};
use invictus_protocols::Int;
use serde_json::Value;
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
fn container_config() -> PgConnectOptions {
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
    config.options([("role", "indexer")])
}
async fn connection() -> PgConnection {
    let mut db = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_user::text")
            .fetch_one(&mut db)
            .await
            .unwrap(),
        "indexer"
    );
    db
}
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn transaction() {
    let mut db = connection().await;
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
    let unscaled = recorded_directory
        .iter()
        .map(|(k, p)| {
            (
                k.clone(),
                Pool {
                    id: p.id,
                    scale: None,
                },
            )
        })
        .collect();
    let start = flush(&mut db, start, recorded_tip, &recorded_batch, &unscaled, 64)
        .await
        .unwrap();
    let mut folded = 0;
    for id in owed(&mut db, &recorded_directory).await.unwrap() {
        assert!(matches!(
            refold(&mut db, stale, &recorded_directory, id).await,
            Err(Error::Cas)
        ));
        folded += refold(&mut db, start, &recorded_directory, id)
            .await
            .unwrap();
    }
    assert_eq!(folded, recorded_batch.swaps.len());
    assert!(owed(&mut db, &recorded_directory).await.unwrap().is_empty());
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
    let head: (i64,i64) = sqlx::query_as("SELECT latest_block,extract(epoch FROM latest_time)::bigint FROM network.heads WHERE chain_no=7").fetch_one(&mut db).await.unwrap();
    assert_eq!(head, (tip.height as i64, 1800000050));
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
    let head: (i64,i64) = sqlx::query_as("SELECT latest_block,extract(epoch FROM latest_time)::bigint FROM network.heads WHERE chain_no=7").fetch_one(&mut db).await.unwrap();
    assert_eq!(head, (fork.height as i64, 1800000030));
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
    // The audit test uses a rolled-back SQL transaction. Keep its side
    // effects in a different Redis DB from the shadow comparison.
    use std::io::{Read, Write};
    let mut socket =
        std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), timeout).unwrap();
    socket.set_read_timeout(Some(timeout)).unwrap();
    socket.set_write_timeout(Some(timeout)).unwrap();
    socket.write_all(b"SELECT 1\r\n").unwrap();
    let mut reply = [0; 5];
    socket.read_exact(&mut reply).unwrap();
    assert_eq!(&reply, b"+OK\r\n");
    let mut redis = invictus_indexer::redis::Redis::new(socket);
    auditor::replay(&mut db, fork, &settings, &mut redis).await;
    assert!(
        redis
            .pipeline(&[vec!["HGET".into(), "local:pool:2".into(), "rev".into()]])
            .unwrap()[0]
            .is_some()
    );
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

fn clmm_account() -> invictus_indexer::solana::Account {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let v: Value = serde_json::from_str(
        include_str!("fixtures/accounts.txt")
            .lines()
            .next()
            .unwrap(),
    )
    .unwrap();
    invictus_indexer::solana::Account {
        owner: v["pool"]["owner"].as_str().unwrap().to_owned(),
        lamports: 1,
        data: STANDARD
            .decode(v["pool"]["data"].as_str().unwrap())
            .unwrap(),
    }
}
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn registered() {
    use invictus_indexer::solana::{Account, register::*};
    let mut db = connection().await;
    let vectors: Vec<Value> = serde_json::from_str(include_str!("fixtures/swaps.json")).unwrap();
    let vector = vectors
        .iter()
        .find(|v| v["pool"]["variant"] == "clmm")
        .unwrap();
    let key = vector["pool"]["address"].as_str().unwrap();
    let account = clmm_account();
    let keys = mints(&account).unwrap();
    let mut accounts = BTreeMap::new();
    for expected in [None, Some(1), Some(0)] {
        let read = Registration {
            key,
            pool: &account,
            mints: &accounts,
            slot: 1,
            created_ms: Some(0),
        };
        let report = register(&mut db, 8, &[read]).await.unwrap();
        if let Some(n) = expected {
            assert_eq!(report.inserted, n);
            assert!(report.refused.is_empty());
        } else {
            assert_eq!(report.refused, [(key.to_owned(), "unknown-mint-owner")]);
            for k in &keys {
                accounts.insert(
                    k.clone(),
                    Account {
                        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA".into(),
                        lamports: 1,
                        data: vec![0; 82],
                    },
                );
            }
        }
    }
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn finalized() {
    use invictus_indexer::{
        solana::{Scan, Signature},
        swaps::{Transaction, extract},
    };
    let mut db = connection().await;
    let rows: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let vectors: Vec<Value> = serde_json::from_str(include_str!("fixtures/swaps.json")).unwrap();
    let v = vectors
        .iter()
        .find(|v| v["pool"]["variant"] == "clmm")
        .unwrap();
    let pool: invictus_indexer::swaps::Pool = serde_json::from_value(v["pool"].clone()).unwrap();
    let tx = &rows[usize::try_from(v["index"].as_u64().unwrap()).unwrap()];
    let swaps = extract(&pool, tx).unwrap();
    let scan = Scan {
        advance: Some(Signature {
            id: tx.signature.clone(),
            slot: tx.slot,
            failed: false,
        }),
        swaps: swaps
            .into_iter()
            .map(|swap| (swap, [9; 32], 1700000001000))
            .collect(),
        ..Default::default()
    };
    let mut cp = slots::Checkpoint::open(&mut db, 8, &pool.address)
        .await
        .unwrap();
    let mut stale = cp.clone();
    let directory = Directory::from([(
        pool.address.clone(),
        Pool {
            id: 1,
            scale: Some(Scale {
                decimals: [9, 6],
                by_amounts: false,
                bin_step: None,
            }),
        },
    )]);
    assert!(
        cp.write(&mut db, &Directory::new(), &scan, None)
            .await
            .is_err()
    );
    assert_eq!(cp.write(&mut db, &directory, &scan, None).await.unwrap(), 1);
    assert!(matches!(
        stale.write(&mut db, &directory, &scan, None).await,
        Err(Error::Cas)
    ));
    assert_eq!(cp.write(&mut db, &directory, &scan, None).await.unwrap(), 1);
    let head: (i64,i64,i64) = sqlx::query_as("SELECT latest_block,finalized_block,extract(epoch FROM latest_time)::bigint FROM network.heads WHERE chain_no=8").fetch_one(&mut db).await.unwrap();
    assert_eq!(head, (tx.slot as i64, tx.slot as i64, 1700000001));
    let restarted = slots::Checkpoint::open(&mut db, 8, &pool.address)
        .await
        .unwrap();
    assert_eq!(restarted.signature.as_ref(), Some(&tx.signature));
    let mut follower = invictus_indexer::solana::apply::Follower::new(8);
    assert_eq!(
        follower
            .watch(&mut db, 1.try_into().unwrap())
            .await
            .unwrap(),
        0
    );
    changed(&mut db, &mut follower, tx.clone(), pool.address).await;
}

async fn changed(
    db: &mut PgConnection,
    follower: &mut invictus_indexer::solana::apply::Follower,
    tx: invictus_indexer::swaps::Transaction,
    address: String,
) {
    use invictus_indexer::{
        solana::{
            apply::{Reads, Settings},
            depth::{Arrays, Seed},
            *,
        },
        swaps::{Pool, Transaction},
    };
    struct Read(Transaction, String);
    impl Arrays for Read {
        fn read(&mut self, _: &str, seeds: &[Seed]) -> Result<Vec<Option<Account>>, &'static str> {
            assert_eq!(seeds[0].prefix, b"pool_tick_array_bitmap_extension");
            Ok(vec![None])
        }
    }
    impl Finalized for Read {
        fn signatures(
            &mut self,
            _: &str,
            _: Option<&str>,
            _: usize,
            _: Option<u64>,
        ) -> Result<Vec<Signature>, String> {
            Ok(vec![Signature {
                id: self.0.signature.clone(),
                slot: self.0.slot,
                failed: false,
            }])
        }
        fn transaction(
            &mut self,
            _: &Pool,
            _: &Signature,
        ) -> Result<Option<(Transaction, Option<u64>)>, String> {
            panic!("a retained signature must not be replayed")
        }
        fn block(&mut self, _: u64) -> Result<Option<BlockInfo>, String> {
            panic!("cursor already proven")
        }
    }
    impl Reads for Read {
        fn observe(
            &mut self,
            _: invictus_protocols::Variant,
            _: &[&Signature],
        ) -> Result<Vec<discovery::Observed>, String> {
            panic!("pool poll only")
        }
        fn confirmed(&mut self, keys: &[String], _: Option<u64>) -> Result<Accounts, String> {
            assert_eq!(keys.len(), 1);
            Ok(Accounts {
                slot: 466547986,
                accounts: vec![(keys[0] == self.1).then(clmm_account)],
            })
        }
    }
    let n = 1.try_into().unwrap();
    let settings = Settings {
        cap: n,
        degraded_after: n,
        reduced: n,
        depth_ms: 60000.try_into().unwrap(),
        max_arrays: n,
        page: n,
        pages: n,
        attempts: n,
        retry_ms: 1000.try_into().unwrap(),
    };
    let mut reader = Read(tx, address);
    let now = || 1794096000000;
    for expected in [1, 0] {
        let report = follower
            .poll(db, &mut reader, &settings, now, || true)
            .await
            .unwrap();
        assert!(report.depth_failure.is_none(), "{:?}", report.depth_failure);
        assert!(
            report.read_failure.is_none() && report.gaps.is_empty() && report.exhausted.is_empty()
        );
        assert_eq!((report.swaps, report.changed), (0, expected));
    }
    assert!(
        follower
            .poll(db, &mut reader, &settings, now, || false)
            .await
            .is_err()
    );
}
#[path = "sim/events.rs"]
mod events;

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn handlers() {
    let mut db = connection().await;
    let mut count = 0;
    for (row, decoded, batch) in events::groups() {
        let chain: i16 = sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE caip2=$1")
            .bind(row["chain"].as_str().unwrap())
            .fetch_one(&mut db)
            .await
            .unwrap();
        let cursor = Cursor::take(&mut db, chain).await.unwrap();
        register(
            &mut db,
            cursor,
            &batch.registered,
            &decoded.creators,
            &decoded.sources,
        )
        .await
        .unwrap();
        let loaded = load(&mut db, chain).await.unwrap();
        let position = &batch.registered[0].at;
        let tip = Block {
            height: position.height,
            hash: position.block_hash,
        };
        flush(&mut db, cursor, tip, &batch, &loaded.directory, 64)
            .await
            .unwrap();
        count += 1;
    }
    assert_eq!(count, 29);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn process_standby() {
    use invictus_indexer::process::{self, Clock};
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        time::{Duration, Instant},
    };
    let mut db = connection().await;
    let lease = Lease {
        scope: "robinhood",
        holder: "standby-test",
    };
    assert!(
        lease
            .acquire(&mut db, 60000.try_into().unwrap())
            .await
            .unwrap()
    );
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let url = std::env::var("INDEXER_TEST_CONTAINER").unwrap();
    let sep = if url.contains('?') { '&' } else { '?' };
    let get = |k: &str| match k {
        "DATABASE_URL" => Some(format!("{url}{sep}options=-c%20role%3Dindexer")),
        "HEALTH_HOST" => Some("127.0.0.1".into()),
        "HEALTH_PORT" => Some(port.to_string()),
        "INVICTUS_ENV" => Some("local".into()),
        "INDEXER_CHAINS" => Some("eip155:4663,solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp".into()),
        "RPC_ROBINHOOD_PRIMARY" | "RPC_SOLANA_PRIMARY" => Some("https://rpc.invalid".into()),
        _ => None,
    };
    let stop = Arc::new(AtomicBool::new(false));
    let shutdown = stop.clone();
    let start = Instant::now();
    let clock = Clock {
        now: Arc::new(move || start.elapsed().as_millis() as u64),
        draw: Arc::new(|| 0.5),
    };
    let probes = tokio::task::spawn_blocking(move || {
        let request = |path: &str| -> std::io::Result<String> {
            let mut socket = TcpStream::connect(("127.0.0.1", port))?;
            socket.set_read_timeout(Some(Duration::from_secs(3)))?;
            write!(socket, "GET /{path} HTTP/1.1\r\nHost: localhost\r\n\r\n")?;
            let mut s = String::new();
            socket.read_to_string(&mut s)?;
            Ok(s)
        };
        let mut ready = false;
        while start.elapsed() < Duration::from_secs(10) {
            if request("readyz").is_ok_and(|s| s.starts_with("HTTP/1.1 200")) {
                ready = request("livez").is_ok_and(|s| s.starts_with("HTTP/1.1 200"))
                    && request("x").is_ok_and(|s| s.starts_with("HTTP/1.1 404"));
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        shutdown.store(true, Ordering::Release);
        ready
    });
    let result = process::run(get, None, clock, stop).await;
    assert_eq!(result, Ok(()));
    assert!(probes.await.unwrap());
    let active: bool = sqlx::query_scalar(
        "SELECT expires_at>clock_timestamp() FROM system.indexer_lease WHERE scope='solana'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert!(!active);
    assert!(
        lease
            .renew(&mut db, 15000.try_into().unwrap())
            .await
            .unwrap()
    );
    lease.release(&mut db).await.unwrap();
}

// The recorded Uniswap log archive has no block timestamps or hashes. A
// controlled clock and distinct test hashes exercise both window boundaries.
#[tokio::test(flavor = "current_thread")]
#[ignore = "tests/directory.mjs runs this on the isolated directory database"]
async fn directory() {
    use alloy_primitives::{Address, hex};
    use invictus_indexer::{adapters::decode, evm::Log};
    let options = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<PgConnectOptions>()
        .unwrap();
    let name = options.get_database().unwrap();
    assert!(
        matches!(options.get_host(), "localhost" | "127.0.0.1")
            && name.len() == 34
            && name.starts_with("t_")
            && name[2..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    let mut db = PgConnection::connect_with(&options.options([("role", "indexer")]))
        .await
        .unwrap();
    let chain: i16 =
        sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE caip2='eip155:1'")
            .fetch_one(&mut db)
            .await
            .unwrap();
    let now = std::env::var("DIRECTORY_NOW")
        .unwrap()
        .parse::<u64>()
        .unwrap();
    let rows: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../packages/protocols/tests/fixtures/uniswap-v2-swaps.json"
    ))
    .unwrap();
    let pool = rows[0]["pair"].as_str().unwrap().to_lowercase();
    let mut logs = vec![];
    for (row, age) in rows.iter().zip([172_920, 90_000, 300, 0]) {
        for field in ["after", "swap"] {
            let log = &row[field]["log"];
            let height = log["blockNumber"].as_u64().unwrap();
            logs.push(Log {
                emitter: pool.parse().unwrap(),
                topics: log["topics"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|s| hex::decode_to_array(s.as_str().unwrap()).unwrap())
                    .collect(),
                data: hex::decode(log["data"].as_str().unwrap()).unwrap(),
                at: Position {
                    height,
                    index: log["logIndex"].as_u64().unwrap() as u32,
                    block_hash: hash(height),
                    tx: hex::decode_to_array(log["transactionHash"].as_str().unwrap()).unwrap(),
                    tx_index: 0,
                    time_ms: (now - age) * 1000,
                },
            });
        }
    }
    match std::env::var("DIRECTORY_STEP").unwrap().as_str() {
        "flush" => {
            let cursor = Cursor::take(&mut db, chain).await.unwrap();
            let factory: Address = "0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f"
                .parse()
                .unwrap();
            let sources = load(&mut db, chain).await.unwrap().sources;
            let tokens = [
                "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
                "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
            ]
            .map(|a| Currency::Token(a.parse().unwrap()));
            let initial = Draft {
                fee_ppb: Some(3_000_000),
                ..Default::default()
            };
            let registration = Event {
                pool: pool.clone(),
                at: logs[0].at.clone(),
                data: Registration {
                    tokens,
                    tick_spacing: None,
                    hook: None,
                    initial: initial.clone(),
                },
            };
            register(
                &mut db,
                cursor,
                &[registration],
                &BTreeMap::from([(pool.clone(), factory)]),
                &sources,
            )
            .await
            .unwrap();
            let loaded = load(&mut db, chain).await.unwrap();
            let tip = logs.last().unwrap().at.clone();
            let decoded = decode(loaded.sources, logs, &BTreeMap::new()).unwrap();
            assert!(decoded.quarantine.is_empty());
            let batch = transform(BTreeMap::from([(pool, initial)]), decoded.events).unwrap();
            assert_eq!(batch.swaps.len(), 4);
            flush(
                &mut db,
                cursor,
                Block {
                    height: tip.height,
                    hash: tip.block_hash,
                },
                &batch,
                &loaded.directory,
                64,
            )
            .await
            .unwrap();
        }
        step @ ("rewind" | "remove") => {
            let cursor = Cursor::take(&mut db, chain).await.unwrap();
            let loaded = load(&mut db, chain).await.unwrap();
            let height = if step == "remove" {
                logs[0].at.height - 1
            } else {
                logs[5].at.height
            };
            rollback(
                &mut db,
                cursor,
                Block {
                    height,
                    hash: hash(height),
                },
                &loaded.directory,
            )
            .await
            .unwrap();
        }
        "windows" => {}
        _ => panic!("unexpected test step"),
    }
    let chains: Vec<i16> = sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE enabled")
        .fetch_all(&mut db)
        .await
        .unwrap();
    for c in chains {
        windows::refresh(&mut db, c).await.unwrap();
    }
}

// The naive oracle: every raw swap priced by itself. Token 1 (6 decimals) quotes token 0 (18).
const RAW: &str = "WITH raw AS MATERIALIZED (
 SELECT s.block_time,s.block_number,s.tx_index,s.event_index,s.amount1>0 AS buy,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(s.amount1) END AS quote,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(s.amount0) END AS base,
   CASE WHEN s.amount0*s.amount1<0 THEN abs(s.amount1)*v.price*1e-6 END AS volume,
   CASE WHEN s.amount0>0 AND s.amount1<0 THEN s.amount0*u.price*1e-18
        WHEN s.amount1>0 AND s.amount0<0 THEN s.amount1*v.price*1e-6 END*0.003 AS fee
 FROM market.swaps s
 LEFT JOIN LATERAL (SELECT CASE WHEN valid_until>s.block_time THEN price_usd END AS price
   FROM asset.usd_observations WHERE token_id=1 AND observed_at<=s.block_time
   ORDER BY observed_at DESC LIMIT 1) u ON true
 LEFT JOIN LATERAL (SELECT CASE WHEN valid_until>s.block_time THEN price_usd END AS price
   FROM asset.usd_observations WHERE token_id=2 AND observed_at<=s.block_time
   ORDER BY observed_at DESC LIMIT 1) v ON true
 WHERE s.pool_id=$1)";

/// Rollup rows that differ from the raw swaps, and the number of frames that equal them.
async fn oracle(db: &mut PgConnection, pool: i64) -> (i64, i64) {
    let minutes = "SELECT count(*) FROM (
  SELECT date_trunc('minute',block_time) AS starts_at,min(block_time) AS first_at,
   max(block_time) AS last_at,
   (array_agg(block_number ORDER BY block_time DESC,block_number DESC,event_index DESC))[1] AS block_number,
   count(*) AS swaps,count(*) FILTER (WHERE buy) AS buys,count(*)-count(volume) AS missing_volume,
   count(*)-count(fee) AS missing_fees,
   CASE WHEN count(volume)=count(*) THEN sum(volume) END AS volume_usd,
   CASE WHEN count(fee)=count(*) THEN sum(fee) END AS fees_usd,
   (array_agg(quote ORDER BY block_time,block_number,event_index))[1] AS first_quote,
   (array_agg(base ORDER BY block_time,block_number,event_index))[1] AS first_base,
   (array_agg(quote ORDER BY block_time DESC,block_number DESC,event_index DESC))[1] AS last_quote,
   (array_agg(base ORDER BY block_time DESC,block_number DESC,event_index DESC))[1] AS last_base
  FROM raw GROUP BY 1) n
 FULL JOIN (SELECT * FROM market.swap_minutes WHERE pool_id=$1) m USING(starts_at)
 WHERE (n.first_at,n.last_at,n.block_number,n.swaps,n.buys,n.missing_volume,n.missing_fees,
   n.volume_usd,n.fees_usd,n.first_quote,n.first_base,n.last_quote,n.last_base)
  IS DISTINCT FROM (m.first_at,m.last_at,m.block_number,m.swaps,m.buys,m.missing_volume,
   m.missing_fees,m.volume_usd,m.fees_usd,m.first_quote,m.first_base,m.last_quote,m.last_base)";
    let frames = "SELECT count(*) FROM market.pool_windows w
 CROSS JOIN LATERAL (SELECT CASE w.timeframe WHEN '5m' THEN interval '5 minutes'
   WHEN '15m' THEN interval '15 minutes' WHEN '30m' THEN interval '30 minutes'
   WHEN '1h' THEN interval '1 hour' WHEN '4h' THEN interval '4 hours'
   ELSE interval '1 day' END AS width) f
 CROSS JOIN LATERAL (SELECT date_trunc('minute',w.as_of)+interval '1 minute'-f.width AS at) edge
 CROSS JOIN LATERAL (SELECT count(*) AS swaps,count(*) FILTER (WHERE buy) AS buys,
   CASE WHEN count(volume)=count(*) THEN round(coalesce(sum(volume),0),36) END AS volume,
   CASE WHEN count(fee)=count(*) THEN round(coalesce(sum(fee),0),36) END AS fees
   FROM raw WHERE block_time>=edge.at AND block_time<=w.as_of) c
 CROSS JOIN LATERAL (SELECT count(*) AS swaps,
   CASE WHEN count(volume)=count(*) THEN round(coalesce(sum(volume),0),36) END AS volume,
   CASE WHEN count(fee)=count(*) THEN round(coalesce(sum(fee),0),36) END AS fees
   FROM raw WHERE block_time>=edge.at-f.width AND block_time<edge.at) p
 LEFT JOIN LATERAL (SELECT quote,base FROM raw WHERE block_time<=w.as_of
   ORDER BY block_time DESC,block_number DESC,event_index DESC LIMIT 1) newest ON c.swaps>0
 LEFT JOIN LATERAL (SELECT quote,base FROM raw WHERE block_time<edge.at
   AND block_time>=date_trunc('minute',w.as_of)+interval '1 minute'-interval '48 hours'
   ORDER BY block_time DESC,block_number DESC,event_index DESC LIMIT 1) opening ON c.swaps>0
 CROSS JOIN LATERAL (SELECT (newest.quote*opening.base-opening.quote*newest.base)*100
   /(opening.quote*newest.base) AS pct) change
 WHERE w.pool_id=$1
   AND (w.swaps,w.buys,w.volume_usd,w.fees_usd,w.volume_prev_usd,w.fees_prev_usd,
        (w.sources->>'swaps_prev')::bigint)
    IS NOT DISTINCT FROM (c.swaps,c.buys,c.volume,c.fees,p.volume,p.fees,p.swaps)
   AND (w.price_change_pct IS NULL)=(change.pct IS NULL)
   AND coalesce(abs(w.price_change_pct-change.pct)<1e-9,true)";
    let mut count = [0; 2];
    for (out, query) in count.iter_mut().zip([minutes, frames]) {
        *out = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("{RAW} {query}")))
            .bind(pool)
            .fetch_one(&mut *db)
            .await
            .unwrap();
    }
    (count[0], count[1])
}

async fn execute(db: &mut PgConnection, query: &'static str) {
    sqlx::raw_sql(query).execute(db).await.unwrap();
}

/// Writes one batch for one pool through the live path, `replays` extra times.
async fn write(
    db: &mut PgConnection,
    mut cursor: Cursor,
    directory: &Directory,
    pool: &str,
    mut events: Vec<Event<Action>>,
    replays: usize,
) -> Cursor {
    for event in &mut events {
        event.pool = pool.into();
    }
    let last = &events.last().unwrap().at;
    let tip = Block {
        height: last.height,
        hash: last.block_hash,
    };
    let draft = Draft {
        fee_ppb: Some(3000000),
        ..Default::default()
    };
    let batch = transform(BTreeMap::from([(pool.into(), draft)]), events).unwrap();
    for _ in 0..=replays {
        cursor = flush(db, cursor, tip, &batch, directory, 64).await.unwrap();
    }
    cursor
}

async fn refresh_now(db: &mut PgConnection, owner: &mut PgConnection) {
    execute(owner, "UPDATE market.pool_due SET window_at=now()").await;
    windows::refresh(db, 7).await.unwrap();
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn rollup() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(
        &mut owner,
        "SET ROLE NONE;
         UPDATE asset.tokens SET decimals=CASE token_id WHEN 1 THEN 18 ELSE 6 END WHERE chain_no=7;
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
         VALUES (1,to_timestamp(1799000000),to_timestamp(1802000000),2200,'routes'),
                (2,to_timestamp(1799000000),to_timestamp(1802000000),0.999,'routes')",
    )
    .await;
    let scale = Scale {
        decimals: [18, 6],
        by_amounts: false,
        bin_step: None,
    };
    let directory = Directory::from([("quiet", 1), ("busy", 2)].map(|(key, id)| {
        let pool = Pool {
            id,
            scale: Some(scale),
        };
        (key.to_owned(), pool)
    }));
    let mut cursor = Cursor::take(&mut db, 7).await.unwrap();

    // 50,000 trades across 48 hours, after one older trade that starts the coverage.
    let start = 1_800_000_000u64;
    let mut events = vec![swap(start - 180_000, 1)];
    events
        .extend((0..50_000u32).map(|n| swap(start - 172_790 + u64::from(n) * 3456 / 1000, n + 2)));
    for chunk in events.chunks(5000) {
        let chunk = chunk.iter().map(|e| swap(e.at.time_ms / 1000, e.at.index));
        cursor = write(&mut db, cursor, &directory, "busy", chunk.collect(), 0).await;
    }
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(oracle(&mut db, 2).await, (0, 6));

    // One full refresh page: the busy pool and 511 pools with a trade every 96 minutes.
    execute(
        &mut owner,
        "INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,
           token0_id,token1_id,fee_kind,fee_ppb,tick_spacing)
         SELECT chain_no,variant_id,family,pool_model,deployment_id,decode(lpad(to_hex(n),40,'0'),'hex'),
           pair_id,token0_id,token1_id,fee_kind,fee_ppb,tick_spacing
         FROM market.pools CROSS JOIN generate_series(1,511) n WHERE pool_id=2;
         INSERT INTO market.swap_minutes SELECT (jsonb_populate_record(m,
           jsonb_build_object('pool_id',p.pool_id))).* FROM market.swap_minutes m
         CROSS JOIN market.pools p
         WHERE m.pool_id=2 AND p.pool_id>2 AND extract(epoch FROM m.starts_at)::bigint%5760=0;
         INSERT INTO market.swaps SELECT (jsonb_populate_record(s,jsonb_build_object('pool_id',p.pool_id,
           'tx_hash','\\x'||lpad(to_hex(p.pool_id),64,'0')))).*
         FROM market.swaps s CROSS JOIN market.pools p WHERE s.pool_id=2 AND p.pool_id>2
           AND s.block_time=(SELECT last_at FROM market.swap_minutes WHERE pool_id=2
             AND extract(epoch FROM starts_at)::bigint%5760=0 ORDER BY starts_at DESC LIMIT 1);
         INSERT INTO market.candle_coverage SELECT (jsonb_populate_record(c,
           jsonb_build_object('pool_id',p.pool_id))).* FROM market.candle_coverage c
         CROSS JOIN market.pools p WHERE c.pool_id=2 AND p.pool_id>2;
         UPDATE market.pool_due SET window_at=NULL WHERE pool_id=1;
         UPDATE market.pool_due SET window_at=now(),rebuild_from_at=NULL WHERE pool_id>1",
    )
    .await;
    let ids: Vec<i64> =
        sqlx::query_scalar("SELECT pool_id FROM market.pools WHERE pool_id>1 ORDER BY 1")
            .fetch_all(&mut db)
            .await
            .unwrap();
    assert_eq!(ids.len(), 512);
    let plan = sqlx::query_scalar::<_, String>(concat!(
        "EXPLAIN (ANALYZE,BUFFERS) ",
        include_str!("../src/store/trades.sql")
    ))
    .bind(&ids)
    .bind(invictus_data::windows::edges())
    .fetch_all(&mut db)
    .await
    .unwrap();
    let repair: Vec<String> = sqlx::query_scalar(concat!(
        "EXPLAIN (ANALYZE,BUFFERS) ",
        include_str!("../src/store/minutes.sql")
    ))
    .bind([2i64].as_slice())
    .bind([1_800_000_000i64 - 60].as_slice())
    .fetch_all(&mut db)
    .await
    .unwrap();
    // A pool's frames must never be found by walking every pool's minutes.
    assert!(!plan.iter().any(|line| line.contains("starts_at_idx")));
    for (label, lines) in [("512 pool frame read", plan), ("one minute repair", repair)] {
        for line in lines
            .iter()
            .filter(|s| s.starts_with("Execution Time") || s.starts_with("  Buffers:"))
        {
            eprintln!("{label}: {line}");
        }
    }
    let clock = std::time::Instant::now();
    windows::refresh(&mut db, 7).await.unwrap();
    let elapsed = clock.elapsed();
    let written: i64 =
        sqlx::query_scalar("SELECT count(*) FROM market.pool_windows WHERE pool_id=ANY($1)")
            .bind(&ids)
            .fetch_one(&mut db)
            .await
            .unwrap();
    assert_eq!(written, 512 * 6);
    eprintln!(
        "one refresh page of 512 pools {elapsed:?}; 196 pages (100k pools) {:?} of work",
        elapsed * 196
    );

    // Random reorgs, replays, gaps in both prices, one-sided swaps and late or corrected prices.
    execute(
        &mut owner,
        "DELETE FROM asset.usd_observations;
         DELETE FROM market.pool_due WHERE pool_id>2;
         SELECT setseed(0.5);
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
         SELECT t,to_timestamp(1803000000+n*1800),to_timestamp(1803000000+n*1800+1800),
           1+floor(random()*1000),'routes',NULL
         FROM generate_series(1,2) t CROSS JOIN generate_series(0,700) n WHERE random()<0.9",
    )
    .await;
    let mut seed = 17u64;
    let mut random = move |below: u64| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) % below
    };
    let mut time = 1_803_200_000u64;
    cursor = write(
        &mut db,
        cursor,
        &directory,
        "quiet",
        vec![swap(time - 180_000, 60_000)],
        0,
    )
    .await;
    let mut times = vec![];
    let mut index = 60_000;
    for round in 0..8 {
        if round > 0 {
            // Orphan a random suffix of what is stored.
            let keep = times.len() - 1 - random(times.len().min(150) as u64) as usize;
            time = times[keep];
            times.retain(|t| *t / 2 <= time / 2);
            let to = Block {
                height: time / 2,
                hash: hash(time / 2),
            };
            cursor = rollback(&mut db, cursor, to, &directory).await.unwrap().0;
            time = time / 2 * 2 + 2;
        }
        let events = (0..200)
            .map(|_| {
                time += if random(4) == 0 {
                    random(2400)
                } else {
                    random(20)
                };
                times.push(time);
                index += 1;
                let mut event = swap(time, index);
                let Action::Swap(trade) = &mut event.data else {
                    unreachable!()
                };
                let amount = |n: u64| Int::from(n + 1);
                let (a, b) = (amount(random(1_000_000_000)), amount(random(1_000_000_000)));
                trade.amounts = match random(16) {
                    0 => [a, b],
                    n if n % 2 == 0 => [a, -b],
                    _ => [-a, b],
                };
                event
            })
            .collect();
        cursor = write(&mut db, cursor, &directory, "quiet", events, round % 2).await;
        // A price that arrives late and one that is corrected, then the worker's page over them.
        sqlx::query(
            "INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
             VALUES ($1,to_timestamp($2::bigint),to_timestamp($2::bigint+600),7,'routes')
             ON CONFLICT DO NOTHING",
        )
        .bind(1 + random(2) as i64)
        .bind((time - random(100_000)) as i64)
        .execute(&mut owner)
        .await
        .unwrap();
        sqlx::query(
            "UPDATE asset.usd_observations SET price_usd=price_usd+1 WHERE (token_id,observed_at)=
             (SELECT token_id,observed_at FROM asset.usd_observations
              WHERE observed_at<=to_timestamp($1::bigint) ORDER BY observed_at DESC LIMIT 1)",
        )
        .bind((time - random(100_000)) as i64)
        .execute(&mut owner)
        .await
        .unwrap();
        execute(
            &mut owner,
            "UPDATE asset.usd_observations SET after_pool=NULL WHERE after_pool IS NOT NULL",
        )
        .await;
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(oracle(&mut db, 1).await, (0, 6), "round {round}");
    }
    let missing: (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE missing_volume>0),count(*) FILTER (WHERE missing_volume=0)
         FROM market.swap_minutes WHERE pool_id=1",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert!(missing.0 > 0 && missing.1 > 0, "{missing:?}");
}

const PRICED: &str = "SET ROLE NONE;
 UPDATE asset.tokens SET decimals=CASE token_id WHEN 1 THEN 18 ELSE 6 END WHERE chain_no=7;
 INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
 VALUES (1,to_timestamp(1799000000),to_timestamp(1809000000),2200,'routes',NULL),
        (2,to_timestamp(1799000000),to_timestamp(1809000000),0.999,'routes',NULL)";

fn one_pool() -> Directory {
    let scale = Scale {
        decimals: [18, 6],
        by_amounts: false,
        bin_step: None,
    };
    let pool = Pool {
        id: 1,
        scale: Some(scale),
    };
    Directory::from([("pool".to_owned(), pool)])
}

async fn day(db: &mut PgConnection) -> (Option<i64>, bool, Option<String>) {
    sqlx::query_as(
        "SELECT swaps::bigint,coalesce(volume_usd=0,false),gaps->>'swaps' FROM market.pool_windows
         WHERE pool_id=1 AND timeframe='1d'",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

/// A quiet pool's zero is measured for as long as its trades are stored, whatever the retention jobs dropped.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn quiet() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let start = 1_800_000_000u64;
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    let events = vec![
        swap(start - 180_000, 1),
        swap(start - 80_000, 2),
        swap(start, 3),
    ];
    write(&mut db, cursor, &one_pool(), "pool", events, 0).await;
    let mut at = async |head: bool, days: i64| {
        let now = 1_800_000_060 + days * 86_400;
        sqlx::query(
            "SELECT drop_chunks(format('%I.%I',hypertable_schema,hypertable_name)::regclass,
               older_than=>to_timestamp($1::bigint)-(config->>'drop_after')::interval)
             FROM timescaledb_information.jobs WHERE proc_name='policy_retention'
               AND hypertable_name IN ('swaps','swap_minutes')",
        )
        .bind(now)
        .execute(&mut owner)
        .await
        .unwrap();
        execute(&mut owner, "DELETE FROM network.heads WHERE chain_no=7").await;
        if head {
            sqlx::query(
                "INSERT INTO network.heads(chain_no,latest_block,safe_block,finalized_block,latest_time,updated_at)
                 VALUES (7,$1/2,$1/2,$1/2,to_timestamp($1::bigint),now())",
            )
            .bind(now)
            .execute(&mut owner)
            .await
            .unwrap();
        }
        refresh_now(&mut db, &mut owner).await;
        day(&mut db).await
    };
    assert_eq!(at(true, 0).await, (Some(2), false, None));
    for days in [4, 29] {
        assert_eq!(at(true, days).await, (Some(0), true, None), "{days} days");
        // Without a followed head the day ends at the last trade, and still holds both of its trades.
        assert_eq!(at(false, days).await, (Some(2), false, None), "{days} days");
    }

    // Real gaps: minutes that miss the last trade, and trades past the proven coverage.
    let gap = (None, false, Some("incomplete swap coverage".to_owned()));
    for damage in [
        "UPDATE market.candle_coverage SET ends_at=ends_at-interval '1 minute' WHERE resolution='1m'",
        "UPDATE market.candle_coverage SET ends_at=ends_at+interval '1 minute' WHERE resolution='1m';
         DELETE FROM market.swap_minutes WHERE starts_at=to_timestamp(1800000000)",
    ] {
        execute(&mut owner, damage).await;
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(day(&mut db).await, gap, "{damage}");
    }
}

/// Prices that arrive between every two pages neither restart a rebuild nor are missed by it.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn rebuild() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    execute(
        &mut owner,
        "INSERT INTO system.settings(key,value)
         VALUES ('indexer.windows','{\"pages\":1,\"repair_minutes\":100}')",
    )
    .await;
    let start = 1_800_000_000u64;
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    let mut events = vec![swap(start - 180_000, 1)];
    events.extend((0..1200u32).map(|n| swap(start - 72_000 + u64::from(n) * 60, n + 2)));
    write(&mut db, cursor, &one_pool(), "pool", events, 0).await;
    execute(
        &mut owner,
        "DELETE FROM market.swap_minutes WHERE starts_at>to_timestamp(1799900000);
         UPDATE market.pool_due SET rebuild_from_at='-infinity',revalue='{}'",
    )
    .await;
    let mut pages = 0;
    loop {
        refresh_now(&mut db, &mut owner).await;
        pages += 1;
        let (rebuilding, owed): (bool, bool) = sqlx::query_as(
            "SELECT rebuild_from_at IS NOT NULL,revalue<>'{}' FROM market.pool_due WHERE pool_id=1",
        )
        .fetch_one(&mut db)
        .await
        .unwrap();
        assert_eq!(rebuilding, pages < 12, "page {pages}");
        if !rebuilding && !owed {
            break;
        }
        assert!(pages < 40, "the prices it passed are never folded");
        // One price for now, and until page 20 one over the ten minutes before a trade long folded.
        sqlx::query(
            "INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
             SELECT 2,to_timestamp(at),to_timestamp(at+600),1+$1::bigint,'routes'
             FROM unnest(ARRAY[1800000000+$1,CASE WHEN $1<20 THEN 1799928000+$1*600 END]) at
             WHERE at IS NOT NULL",
        )
        .bind(pages)
        .execute(&mut owner)
        .await
        .unwrap();
        execute(
            &mut owner,
            "UPDATE asset.usd_observations SET after_pool=NULL WHERE after_pool IS NOT NULL",
        )
        .await;
    }
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(oracle(&mut db, 1).await, (0, 6));
}

/// A fork that takes back the newest trade also moves the frames that end at it, past what a rebuild folded.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn fork() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let start = 1_800_000_000u64;
    let to = Block {
        height: (start - 100) / 2,
        hash: hash((start - 100) / 2),
    };
    // Trades from 60 hours to 11 hours before the one the fork takes back.
    let mut events = vec![swap(start - 500_000, 1)];
    events.extend((0..60u32).map(|n| swap(start - 216_000 + u64::from(n) * 3000, n + 2)));
    let mut cursor = Cursor::take(&mut db, 7).await.unwrap();
    cursor = write(&mut db, cursor, &one_pool(), "pool", events, 0).await;
    for head in [false, true] {
        cursor = write(
            &mut db,
            cursor,
            &one_pool(),
            "pool",
            vec![swap(start, 99)],
            0,
        )
        .await;
        execute(
            &mut owner,
            "DELETE FROM network.heads WHERE chain_no=7;
             DELETE FROM market.swap_minutes;
             UPDATE market.pool_due SET rebuild_from_at='-infinity',revalue='{}'",
        )
        .await;
        if head {
            execute(
                &mut owner,
                "INSERT INTO network.heads(chain_no,latest_block,safe_block,finalized_block,latest_time,updated_at)
                 VALUES (7,1,1,1,to_timestamp(1800000000),now())",
            )
            .await;
        }
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(oracle(&mut db, 1).await.1, 6, "head {head}, rebuilt");
        cursor = rollback(&mut db, cursor, to, &one_pool()).await.unwrap().0;
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(oracle(&mut db, 1).await.1, 6, "head {head}, forked");
    }
}

/// One fork takes back trades of a pool that stays, and every trade of two that were first observed above it: one goes,
/// one is still named by a position.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn observed() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let start = 1_800_000_000u64;
    let to = Block {
        height: (start - 100) / 2,
        hash: hash((start - 100) / 2),
    };
    sqlx::query(
        "UPDATE market.pools SET observed_block=$1,verified_block=$1,verified_hash=decode(repeat('07',32),'hex')
         WHERE pool_id>1",
    )
    .bind(start as i64 / 2)
    .execute(&mut owner)
    .await
    .unwrap();
    execute(
        &mut owner,
        "INSERT INTO market.positions(chain_no,variant_id,position_model,pool_id,position_ref,owner,status,block_number)
         SELECT chain_no,variant_id,'nft',pool_id,'\\x01',decode(repeat('04',20),'hex'),'open',1
         FROM market.pools WHERE pool_id=3",
    )
    .await;
    let mut directory = one_pool();
    let scale = directory["pool"].scale;
    directory.extend([2, 3].map(|id| (id.to_string(), Pool { id, scale })));
    let mut events = vec![swap(start - 500_000, 1)];
    events.extend((0..60u32).map(|n| swap(start - 216_000 + u64::from(n) * 3000, n + 2)));
    let mut cursor = Cursor::take(&mut db, 7).await.unwrap();
    cursor = write(&mut db, cursor, &directory, "pool", events, 0).await;
    for (pool, n) in [("2", 100), ("3", 200), ("pool", 300)] {
        let events = (0..3u32).map(|i| swap(start + u64::from(n + i), n + i));
        cursor = write(&mut db, cursor, &directory, pool, events.collect(), 0).await;
    }
    refresh_now(&mut db, &mut owner).await;
    // Three seconds of trades cover no frame yet, but do have their minute.
    for (pool, frames) in [(1, 6), (2, 0), (3, 0)] {
        assert_eq!(oracle(&mut db, pool).await, (0, frames), "pool {pool}");
    }
    rollback(&mut db, cursor, to, &directory).await.unwrap();
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(oracle(&mut db, 1).await, (0, 6));
    let left = |table: &'static str| {
        sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(format!(
            "SELECT DISTINCT pool_id FROM market.{table} ORDER BY 1"
        )))
    };
    for (table, pools) in [
        ("swap_minutes", vec![1]),
        ("pools", vec![1, 3]),
        ("pool_windows", vec![1, 3]),
        // The removed pool stays until the worker takes it out of the directory.
        ("pool_due", vec![1, 2, 3]),
        (
            "pool_due WHERE rebuild_from_at IS NOT NULL OR revalue<>'{}'",
            vec![],
        ),
    ] {
        assert_eq!(
            left(table).fetch_all(&mut db).await.unwrap(),
            pools,
            "{table}"
        );
    }
    let kept: Vec<(Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT w.swaps::bigint,p.observed_block,w.gaps->>'swaps' FROM market.pool_windows w
         JOIN market.pools p USING(pool_id) WHERE pool_id=3",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    assert_eq!(
        kept,
        vec![(None, None, "incomplete swap coverage".to_owned()); 6]
    );
}

/// Late prices that hold for a shorter time than the price they replace leave none of its trades behind.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn shorter() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(
        &mut owner,
        "SET ROLE NONE;
         UPDATE asset.tokens SET decimals=CASE token_id WHEN 1 THEN 18 ELSE 6 END WHERE chain_no=7;
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
         VALUES (1,to_timestamp(1799000000),to_timestamp(1809000000),2200,'routes',NULL),
                (2,to_timestamp(1799999900),to_timestamp(1800003600),5,'routes',NULL)",
    )
    .await;
    // The first trade only starts the coverage, before anything a frame reads.
    let mut trades = vec![swap(1_800_000_000 - 180_000, 99)];
    trades.extend((0..30u32).map(|n| swap(1_800_000_000 + u64::from(n) * 60, n + 1)));
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    write(&mut db, cursor, &one_pool(), "pool", trades, 0).await;
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(oracle(&mut db, 1).await, (0, 6));
    // Both stored before either is paged, then two more, paged newest first.
    for (late, page) in [
        (
            "INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source) VALUES
             (2,to_timestamp(1800000100),to_timestamp(1800000160),7,'routes'),
             (2,to_timestamp(1800000400),to_timestamp(1800000460),8,'routes')",
            "UPDATE asset.usd_observations SET after_pool=NULL WHERE after_pool IS NOT NULL",
        ),
        (
            "INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source) VALUES
             (2,to_timestamp(1799999950),to_timestamp(1799999960),9,'routes'),
             (2,to_timestamp(1799999990),to_timestamp(1800000090),6,'routes')",
            "UPDATE asset.usd_observations SET after_pool=NULL WHERE observed_at=to_timestamp(1799999990);
             UPDATE asset.usd_observations SET after_pool=NULL WHERE after_pool IS NOT NULL",
        ),
    ] {
        execute(&mut owner, late).await;
        execute(&mut owner, page).await;
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(oracle(&mut db, 1).await, (0, 6), "{late}");
    }
}

/// Days the policy has compressed still take late prices and forks, for more busy pools than one statement may unpack
/// by default.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn compressed() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let start = 1_800_000_000u64;
    let mut events = vec![swap(start - 600_000, 1)];
    events.extend((0..40u32).map(|n| swap(start - 400_000 + u64::from(n) * 600, n + 2)));
    events.push(swap(start, 99));
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    let cursor = write(&mut db, cursor, &one_pool(), "pool", events, 0).await;
    // 150 busy pools share the old day; each has one trade in the minute that is priced again.
    execute(
        &mut owner,
        "INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,
           token0_id,token1_id,fee_kind,fee_ppb,tick_spacing)
         SELECT chain_no,variant_id,family,pool_model,deployment_id,decode(lpad(to_hex(n),40,'0'),'hex'),
           pair_id,token0_id,token1_id,fee_kind,fee_ppb,tick_spacing
         FROM market.pools CROSS JOIN generate_series(1,150) n WHERE pool_id=1;
         INSERT INTO market.swaps SELECT (jsonb_populate_record(s,jsonb_build_object('pool_id',p.pool_id,
           'tx_hash','\\x'||lpad(to_hex(1000000+p.pool_id),64,'0')))).*
         FROM market.swaps s CROSS JOIN market.pools p
         WHERE s.pool_id=1 AND p.pool_id>1 AND s.block_time=to_timestamp(1799600000);
         INSERT INTO market.swap_minutes SELECT p.pool_id,t,t+interval '20 seconds',t+interval '20 seconds',block_number,
           swaps,buys,missing_volume,missing_fees,volume_usd,fees_usd,first_quote,first_base,last_quote,last_base
         FROM market.swap_minutes m CROSS JOIN market.pools p
         CROSS JOIN generate_series('2027-01-10 00:00Z'::timestamptz,'2027-01-10 23:59Z',interval '1 minute') t
         WHERE m.pool_id=1 AND p.pool_id>1 AND m.first_at=to_timestamp(1799600000);
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
         VALUES (2,to_timestamp(1799600030),to_timestamp(1809000000),0.999,'routes',NULL);
         UPDATE market.pool_due SET rebuild_from_at=NULL,revalue='{}';
         SELECT compress_chunk(c) FROM show_chunks('market.swaps',older_than=>to_timestamp(1800000000)-interval '2 days') c;
         SELECT compress_chunk(c) FROM show_chunks('market.swap_minutes',older_than=>to_timestamp(1800000000)-interval '2 days') c",
    )
    .await;
    refresh_now(&mut db, &mut owner).await;
    execute(
        &mut owner,
        "INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
         VALUES (2,to_timestamp(1799600000),to_timestamp(1799600030),7,'routes');
         UPDATE asset.usd_observations SET after_pool=NULL WHERE after_pool IS NOT NULL",
    )
    .await;
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(oracle(&mut db, 1).await, (0, 6), "late price");
    let corrected: (i64, i64) = sqlx::query_as(
        "SELECT count(*),count(*) FILTER (WHERE volume_usd IS DISTINCT FROM
           (SELECT volume_usd FROM market.swap_minutes WHERE pool_id=1 AND starts_at=m.starts_at))
         FROM market.swap_minutes m WHERE starts_at=date_trunc('minute',to_timestamp(1799600000))",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(corrected, (151, 0));

    // First only the newest, uncompressed trade is taken back, then half of the compressed day.
    let mut directory = one_pool();
    let scale = directory["pool"].scale;
    let others: Vec<i64> = sqlx::query_scalar("SELECT pool_id FROM market.pools WHERE pool_id>1")
        .fetch_all(&mut db)
        .await
        .unwrap();
    directory.extend(
        others
            .into_iter()
            .map(|id| (id.to_string(), Pool { id, scale })),
    );
    let mut cursor = cursor;
    for time in [start - 100, start - 400_000 + 20 * 600] {
        let to = Block {
            height: time / 2,
            hash: hash(time / 2),
        };
        cursor = rollback(&mut db, cursor, to, &directory).await.unwrap().0;
        refresh_now(&mut db, &mut owner).await;
        assert_eq!(oracle(&mut db, 1).await, (0, 6), "fork to {time}");
    }
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn handover() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let t = 1_800_000_030;
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    let cursor = write(
        &mut db,
        cursor,
        &one_pool(),
        "pool",
        vec![swap(t - 180_000, 1), swap(t - 285, 2), swap(t - 120, 3)],
        0,
    )
    .await;
    execute(&mut owner,
        "DELETE FROM market.swap_minutes;
         UPDATE market.pool_due SET rebuild_from_at=NULL,revalue='{}';
         INSERT INTO system.settings(key,value) VALUES ('indexer.windows','{\"pages\":1,\"repair_minutes\":1}')",
    ).await;
    let cursor = write(&mut db, cursor, &one_pool(), "pool", vec![swap(t, 4)], 0).await;
    for _ in 0..2 {
        windows::refresh(&mut db, 7).await.unwrap();
        let partial: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT FROM market.pool_windows WHERE pool_id=1 AND timeframe='5m' AND swaps=1)",
        ).fetch_one(&mut db).await.unwrap();
        assert!(!partial, "only the newest trade was counted");
    }
    windows::refresh(&mut db, 7).await.unwrap();
    assert_eq!(oracle(&mut db, 1).await.1, 6);
    let frame: (i32, i32, i64) = sqlx::query_as(
        "SELECT swaps,(sources->>'swaps_prev')::int,extract(epoch FROM (sources->>'starts_at')::timestamptz)::bigint
         FROM market.pool_windows WHERE pool_id=1 AND timeframe='5m'",
    ).fetch_one(&mut db).await.unwrap();
    assert_eq!(frame, (2, 1, t as i64 - 270));

    // The other writer can also add a swap at the very instant the last counted minute ends with.
    let cursor = write(
        &mut db,
        cursor,
        &one_pool(),
        "pool",
        vec![swap(t + 60, 5), swap(t + 60, 6)],
        0,
    )
    .await;
    execute(
        &mut owner,
        "UPDATE market.swap_minutes SET swaps=1,buys=least(buys,1),missing_volume=least(missing_volume,1),
           missing_fees=least(missing_fees,1) WHERE swaps=2",
    )
    .await;
    write(
        &mut db,
        cursor,
        &one_pool(),
        "pool",
        vec![swap(t + 120, 7)],
        0,
    )
    .await;
    for _ in 0..8 {
        windows::refresh(&mut db, 7).await.unwrap();
    }
    let swaps: i32 = sqlx::query_scalar(
        "SELECT swaps FROM market.pool_windows WHERE pool_id=1 AND timeframe='5m'",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert_eq!(swaps, 5, "a swap at the last counted instant was missed");
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn closing_tvl() {
    let mut db = connection().await;
    let mut owner = PgConnection::connect_with(&container_config())
        .await
        .unwrap();
    execute(&mut owner, PRICED).await;
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    write(
        &mut db,
        cursor,
        &one_pool(),
        "pool",
        vec![swap(1_799_820_000, 1), swap(1_800_000_030, 2)],
        0,
    )
    .await;
    execute(&mut owner,
        "INSERT INTO market.pool_reserves(pool_id,chain_no,block_number,event_index,block_time,reserve0,reserve1)
         VALUES (1,7,100,0,to_timestamp(1799999759),1e18,1e6),(1,7,101,0,to_timestamp(1799999760),9e18,9e6);
         INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source,after_pool)
         VALUES (1,to_timestamp(1799999700),to_timestamp(1799999760),1,'routes',NULL),
                (2,to_timestamp(1799999700),to_timestamp(1799999760),1,'routes',NULL),
                (1,to_timestamp(1799999760),to_timestamp(1800000300),10,'routes',NULL)",
    ).await;
    refresh_now(&mut db, &mut owner).await;
    let prior =
        "SELECT tvl_prev_usd::bigint FROM market.pool_windows WHERE pool_id=1 AND timeframe='5m'";
    assert_eq!(
        sqlx::query_scalar::<_, Option<i64>>(prior)
            .fetch_one(&mut db)
            .await
            .unwrap(),
        Some(2)
    );
    execute(
        &mut owner,
        "UPDATE asset.usd_observations SET valid_until=to_timestamp(1799999759)
         WHERE token_id=2 AND observed_at=to_timestamp(1799999700)",
    )
    .await;
    refresh_now(&mut db, &mut owner).await;
    assert_eq!(
        sqlx::query_scalar::<_, Option<i64>>(prior)
            .fetch_one(&mut db)
            .await
            .unwrap(),
        None
    );
}

/// One Rust run of the handover runbook. The script runs the TypeScript writer between two of them.
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn handback() {
    let mut db = connection().await;
    let cursor = Cursor::take(&mut db, 7).await.unwrap();
    // The swaps to write as time:number, and the wrong minutes and right frames to find afterwards.
    let pairs = |name: &str| -> Vec<(u64, u32)> {
        let raw = std::env::var(name).unwrap();
        raw.split_terminator(',')
            .map(|pair| {
                let (a, b) = pair.split_once(':').unwrap();
                (a.parse().unwrap(), b.parse().unwrap())
            })
            .collect()
    };
    let events: Vec<_> = pairs("HANDBACK_SWAPS")
        .into_iter()
        .map(|(at, n)| swap(at, n))
        .collect();
    if !events.is_empty() {
        write(&mut db, cursor, &one_pool(), "pool", events, 0).await;
    }
    windows::refresh(&mut db, 7).await.unwrap();
    for (minutes, frames) in pairs("HANDBACK_FINDS") {
        assert_eq!(
            oracle(&mut db, 1).await,
            (minutes as i64, i64::from(frames))
        );
    }
}
