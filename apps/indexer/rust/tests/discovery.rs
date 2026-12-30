#![cfg(feature = "live-store")]
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_indexer::{
    solana::{
        apply::{Follower, Reads, Settings},
        depth::{Arrays, Seed},
        discovery::{Observed, discover},
        *,
    },
    swaps::{Pool, Transaction},
};
use invictus_protocols::Variant;
use serde_json::Value;
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::collections::BTreeMap;

struct Replay {
    accounts: BTreeMap<String, Account>,
    transactions: BTreeMap<String, Observed>,
    missing_block: bool,
    failed_read: bool,
}
fn account(v: &Value) -> Account {
    Account {
        owner: v["owner"].as_str().unwrap().into(),
        data: STANDARD.decode(v["data"].as_str().unwrap()).unwrap(),
        lamports: 1,
    }
}
impl Replay {
    fn new() -> Self {
        let dlmm: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocols/tests/fixtures/meteora-dlmm-lbpair.json"
        ))
        .unwrap();
        let damm: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocols/tests/fixtures/meteora-damm-pools.json"
        ))
        .unwrap();
        let clmm: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocols/tests/fixtures/raydium-clmm-pool.json"
        ))
        .unwrap();
        let cpmm: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocols/tests/fixtures/raydium-cpmm-accounts.json"
        ))
        .unwrap();
        let mut accounts = BTreeMap::from([(
            cpmm["config"].as_str().unwrap().into(),
            account(&cpmm["accounts"][1]),
        )]);
        let mut transactions = BTreeMap::new();
        let cases: Vec<Value> = serde_json::from_str(include_str!("fixtures/swaps.json")).unwrap();
        let recorded: Vec<Transaction> = serde_json::from_str(include_str!(
            "../../tests/fixtures/solana-transactions.json"
        ))
        .unwrap();
        for (key, pool) in [
            (&dlmm["key"], &dlmm),
            (&clmm["key"], &clmm),
            (&cpmm["pool"], &cpmm["accounts"][0]),
            (&damm["accounts"][0]["key"], &damm["accounts"][0]),
        ] {
            let pool = account(pool);
            let key = key.as_str().unwrap().to_owned();
            for mint in register::mints(&pool).unwrap() {
                accounts.insert(
                    mint,
                    Account {
                        owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA".into(),
                        lamports: 1,
                        data: vec![0; 82],
                    },
                );
            }
            // No DAMM creation transaction is recorded. Exercise its creation-only path
            // with a synthetic signature and the actual recorded pool bytes.
            let swap = pool.owner != Variant::Damm.program().to_string();
            let tx = if swap {
                let index = cases
                    .iter()
                    .position(|v| v["pool"]["address"] == key)
                    .unwrap();
                recorded[index].clone()
            } else {
                Transaction {
                    signature: "1".repeat(64),
                    slot: damm["slot"].as_u64().unwrap(),
                    failed: false,
                    logs: None,
                    inner: Some(vec![]),
                }
            };
            transactions.insert(
                pool.owner.clone(),
                Observed {
                    tx,
                    time: None,
                    pools: BTreeMap::from([(key.clone(), swap)]),
                },
            );
            accounts.insert(key, pool);
        }
        Self {
            accounts,
            transactions,
            missing_block: false,
            failed_read: false,
        }
    }
}
impl Arrays for Replay {
    fn read(&mut self, _: &str, _: &[Seed]) -> Result<Vec<Option<Account>>, &'static str> {
        panic!("no depth scan")
    }
}
impl Finalized for Replay {
    fn signatures(
        &mut self,
        key: &str,
        _: Option<&str>,
        _: usize,
        _: Option<u64>,
    ) -> Result<Vec<Signature>, String> {
        let Some(observed) = self.transactions.get(key) else {
            return Ok(vec![]);
        };
        let tx = &observed.tx;
        Ok(vec![Signature {
            id: tx.signature.clone(),
            slot: tx.slot,
            failed: false,
        }])
    }
    fn transaction(&mut self, _: &Pool, _: &Signature) -> Result<TxRead, String> {
        panic!("program batch only")
    }
    fn block(&mut self, _: u64) -> Result<Option<BlockInfo>, String> {
        Ok((!self.missing_block).then_some(([9; 32], Some(1700000001))))
    }
}
impl Reads for Replay {
    fn observe(&mut self, variant: Variant, rows: &[&Signature]) -> Result<Vec<Observed>, String> {
        assert_eq!(rows.len(), 1);
        let o = &self.transactions[&variant.program().to_string()];
        Ok(vec![Observed {
            tx: o.tx.clone(),
            time: o.time,
            pools: o.pools.clone(),
        }])
    }
    fn confirmed(&mut self, keys: &[String], min: Option<u64>) -> Result<Accounts, String> {
        assert!((1..=100).contains(&keys.len()));
        if self.failed_read {
            return Err("offline".into());
        }
        Ok(Accounts {
            slot: min.unwrap(),
            accounts: keys.iter().map(|k| self.accounts.get(k).cloned()).collect(),
        })
    }
}
async fn snapshot(db: &mut PgConnection) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT row FROM (
        SELECT to_jsonb(t)::text AS row FROM market.pools t
        UNION ALL SELECT to_jsonb(t)::text FROM market.pairs t
        UNION ALL SELECT to_jsonb(t)::text FROM asset.tokens t
        UNION ALL SELECT to_jsonb(t)::text FROM market.swaps t
        UNION ALL SELECT to_jsonb(t)::text FROM network.checkpoints t
    ) rows ORDER BY row",
    )
    .fetch_all(db)
    .await
    .unwrap()
}
#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/postgres.mjs in an isolated Testcontainer"]
async fn discovery() {
    let config = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<PgConnectOptions>()
        .unwrap();
    assert!(matches!(config.get_host(), "localhost" | "127.0.0.1"));
    let id = config.get_database().unwrap().strip_prefix("t_").unwrap();
    assert!(id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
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
    let chain = sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE vm='svm'")
        .fetch_one(&mut db)
        .await
        .unwrap();
    let n = 1.try_into().unwrap();
    let limits = Settings {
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
    let before = snapshot(&mut db).await;
    // Only the seed registry and the gas coins are present before the first finalized program scan.
    let seeded: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM asset.tokens t WHERE t.standard='native'
           OR EXISTS (SELECT FROM asset.anchors a WHERE a.token_id=t.token_id)",
    )
    .fetch_one(&mut db)
    .await
    .unwrap();
    assert!(seeded > 0);
    assert_eq!(before.len(), seeded as usize);
    let mut idle = Replay::new();
    idle.transactions.clear();
    discover(&mut db, chain, &mut idle, &limits, || true)
        .await
        .unwrap();
    assert_eq!(before, snapshot(&mut db).await);
    for reason in [
        "account read failed",
        "missing account",
        "missing block",
        "unknown-mint-owner",
        "undecodable",
    ] {
        let mut tx = db.begin().await.unwrap();
        let mut rpc = Replay::new();
        match reason {
            "account read failed" => rpc.failed_read = true,
            "missing account" => rpc.accounts.clear(),
            "missing block" => rpc.missing_block = true,
            "unknown-mint-owner" => {
                for a in rpc.accounts.values_mut().filter(|a| a.data.len() == 82) {
                    a.owner = "1".repeat(32)
                }
            }
            _ => {
                for o in rpc.transactions.values() {
                    for key in o.pools.keys() {
                        rpc.accounts.get_mut(key).unwrap().data.clear()
                    }
                }
            }
        }
        let report = discover(&mut tx, chain, &mut rpc, &limits, || true)
            .await
            .unwrap();
        assert_eq!((report.registered, report.swaps), (0, 0));
        assert_eq!(report.refused.len(), 4, "{:?}", report.refused);
        assert!(
            report.refused.iter().all(|(_, r)| r == reason),
            "{:?}",
            report.refused
        );
        if matches!(reason, "account read failed" | "missing block") {
            let retry = discover(&mut tx, chain, &mut Replay::new(), &limits, || true)
                .await
                .unwrap();
            assert_eq!((retry.registered, retry.swaps), (4, 3));
        } else {
            let retry = discover(&mut tx, chain, &mut Replay::new(), &limits, || true)
                .await
                .unwrap();
            assert_eq!((retry.registered, retry.swaps), (0, 0));
        }
        tx.rollback().await.unwrap();
    }
    // The previous signature is outside the one-page budget. Only the
    // program moves to the new head. The pool starts at its observed swap.
    {
        let mut tx = db.begin().await.unwrap();
        let mut rpc = Replay::new();
        let program = Variant::Clmm.program().to_string();
        rpc.transactions.retain(|k, _| *k == program);
        let o = rpc.transactions.get_mut(&program).unwrap();
        let pools = std::mem::take(&mut o.pools);
        let current = o.tx.clone();
        o.tx.slot -= 10;
        o.tx.signature = "1".repeat(64);
        discover(&mut tx, chain, &mut rpc, &limits, || true)
            .await
            .unwrap();
        let o = rpc.transactions.get_mut(&program).unwrap();
        o.tx = current.clone();
        o.pools = pools;
        let report = discover(&mut tx, chain, &mut rpc, &limits, || true)
            .await
            .unwrap();
        assert_eq!(report.gaps, [program]);
        assert_eq!((report.registered, report.swaps), (1, 1));
        let gap: (String, String) = sqlx::query_as(
            "SELECT raw->>'fromSlot',raw->>'toSlot' FROM network.quarantine
             WHERE chain_no=$1 AND reason='solana-discovery-gap'",
        )
        .bind(chain)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        assert_eq!(
            gap,
            ((current.slot - 10).to_string(), current.slot.to_string())
        );
        let replay = discover(&mut tx, chain, &mut rpc, &limits, || true)
            .await
            .unwrap();
        assert!(replay.gaps.is_empty());
        assert_eq!((replay.registered, replay.swaps), (0, 0));
        tx.rollback().await.unwrap();
    }
    for rollback in [true, false] {
        let mut tx = db.begin().await.unwrap();
        let report = discover(&mut tx, chain, &mut Replay::new(), &limits, || true)
            .await
            .unwrap();
        assert!(report.refused.is_empty(), "{:?}", report.refused);
        assert_eq!((report.registered, report.swaps), (4, 3));
        // A transaction containing a swap only proves the pool already existed.
        let ages: Vec<(String, Option<i64>, Option<i64>)> = sqlx::query_as(
            "SELECT v.slug,p.created_block,extract(epoch FROM p.created_on_chain_at)::bigint
             FROM market.pools p JOIN dex.variants v USING(variant_id) ORDER BY v.slug",
        )
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert_eq!(ages.len(), 4);
        let replay = Replay::new();
        let created = replay.transactions[&Variant::Damm.program().to_string()]
            .tx
            .slot;
        for (variant, height, time) in ages {
            if variant == "damm-v2" {
                assert_eq!(
                    (height, time),
                    (Some(created.try_into().unwrap()), Some(1700000001))
                );
            } else {
                assert_eq!((height, time), (None, None));
            }
        }
        let first = snapshot(&mut tx).await;
        let again = discover(&mut tx, chain, &mut Replay::new(), &limits, || true)
            .await
            .unwrap();
        assert_eq!((again.registered, again.swaps), (0, 0));
        assert_eq!(first, snapshot(&mut tx).await);
        assert_eq!(
            Follower::new(chain)
                .watch(&mut tx, limits.cap)
                .await
                .unwrap(),
            3
        );
        if rollback {
            tx.rollback().await.unwrap();
            assert_eq!(before, snapshot(&mut db).await);
        } else {
            tx.commit().await.unwrap();
            let restart = discover(&mut db, chain, &mut Replay::new(), &limits, || true)
                .await
                .unwrap();
            assert_eq!((restart.registered, restart.swaps), (0, 0));
            assert_eq!(first, snapshot(&mut db).await);
        }
    }
}
