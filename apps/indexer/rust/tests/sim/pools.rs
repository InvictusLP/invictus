use alloy_primitives::{Address, Bytes, address, hex, keccak256};
use alloy_sol_types::SolValue;
use invictus_indexer::{
    evm::{Endpoint, Failure, Limits, Source, plan},
    runner::{Runner, Settings, Step},
    store::{Error, Lease},
};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, postgres::PgConnectOptions};
use std::{cell::RefCell, collections::BTreeMap, rc::Rc};

const POOL: Address = address!("52e65b17fb6e5ba00ed806f37afcd2daa50271ca");
const FACTORY: Address = address!("1f7d7550b1b028f7571e69a784071f0205fd2efa");
const WETH: Address = address!("0bd7d308f8e1639fab988df18a8011f41eacad73");
const USDG: Address = address!("5fc5360d0400a0fd4f2af552add042d716f1d168");
const MULTICALL: Address = address!("ca11bde05977b3631167028862be2a173976ca11");
const FIRST: u64 = 149_476_606;
const LAST: u64 = 149_476_705;
/// Block, log, amount0, amount1 and tick of each recorded swap.
const SWAPS: [(i64, i32, &str, &str, i32); 8] = [
    (149476606, 2, "-728826713759518784", "1121784333", -202931),
    (149476607, 18, "-302692244717188725", "465932992", -202931),
    (149476608, 5, "-265395064992233726", "408540800", -202930),
    (149476609, 2, "-117368181137534756", "180678604", -202930),
    (149476609, 8, "-210422093554069326", "323936193", -202930),
    (149476680, 7, "304484899541897001", "-468644636", -202930),
    (149476680, 10, "113092223775282939", "-174058655", -202931),
    (149476681, 4, "649564018015819008", "-999671766", -202932),
];
const LIQUIDITY: &str = "473951844405238313";

#[derive(Clone, Copy, PartialEq)]
enum Node {
    Healthy,
    /// No state at all, as an endpoint that is down.
    Silent,
    /// Every state read is refused, as by a rate limit.
    Refusing,
    /// The factory's own answer is missing.
    NoListing,
    /// Only the head's state is held.
    Pruned,
}
#[derive(Clone, Copy)]
enum Answer {
    Word([u8; 32]),
    /// Spends all the gas the call was given.
    Burn,
    /// Returns so much that a Multicall copying it runs out of gas as a whole.
    Flood,
}
struct Chain {
    head: u64,
    /// Blocks from here on are on another branch.
    fork: u64,
    logs: Vec<Value>,
    contracts: BTreeMap<Address, BTreeMap<&'static str, Answer>>,
    node: Node,
    state_reads: usize,
}
#[derive(Clone)]
struct Handle(Rc<RefCell<Chain>>);

fn number(n: u64) -> [u8; 32] {
    let mut word = [0; 32];
    word[24..].copy_from_slice(&n.to_be_bytes());
    word
}
fn word(a: Address) -> Answer {
    Answer::Word(a.into_word().0)
}
fn height(v: &Value) -> u64 {
    u64::from_str_radix(v.as_str().unwrap().strip_prefix("0x").unwrap(), 16).unwrap()
}
impl Chain {
    fn new() -> Self {
        let logs =
            serde_json::from_str(include_str!("../fixtures/robinhood-v3-swaps.json")).unwrap();
        let pool = BTreeMap::from([
            ("factory()", word(FACTORY)),
            ("token0()", word(WETH)),
            ("token1()", word(USDG)),
            ("fee()", Answer::Word(number(100))),
            ("tickSpacing()", Answer::Word(number(1))),
        ]);
        Self {
            head: FIRST - 1,
            fork: u64::MAX,
            logs,
            contracts: BTreeMap::from([(POOL, pool)]),
            node: Node::Healthy,
            state_reads: 0,
        }
    }
    fn hash(&self, n: u64) -> String {
        if n < self.fork
            && let Some(log) = self.logs.iter().find(|l| height(&l["blockNumber"]) == n)
        {
            return log["blockHash"].as_str().unwrap().into();
        }
        let mut hash = number(n);
        if n >= self.fork {
            // Each branch has hashes of its own.
            hash[..8].copy_from_slice(&self.fork.to_be_bytes());
        } else {
            hash[0] = 1;
        }
        hex::encode_prefixed(hash)
    }
    fn time(n: u64) -> u64 {
        0x6b3465a0
            + match n {
                ..149476680 => 0,
                149476680 => 7,
                149476681 => 8,
                _ => 10,
            }
    }
    fn header(&self, n: u64) -> Value {
        let hit = self.logs.iter().any(|l| height(&l["blockNumber"]) == n);
        json!({"number":format!("{n:#x}"),"hash":self.hash(n),"parentHash":self.hash(n-1),
            "timestamp":format!("{:#x}",Self::time(n)),
            "logsBloom":hex::encode_prefixed([if hit {255u8} else {0};256])})
    }
    /// The same log at the same place, from another contract.
    fn copy(&mut self, emitter: Address, from: usize, index: u64) {
        let mut log = self.logs[from].clone();
        log["address"] = json!(emitter);
        log["logIndex"] = json!(format!("{index:#x}"));
        self.logs.push(log);
    }
    fn getter(&self, to: Address, data: &[u8]) -> Option<Answer> {
        self.contracts
            .get(&to)?
            .iter()
            .find(|(name, _)| data[..4] == keccak256(name)[..4])
            .map(|(_, a)| *a)
    }
    /// The creation-code read: a table of address and selector after the program,
    /// answered with a flag and one word each. No entry can touch another.
    fn fields(&self, call: &Value) -> Vec<u8> {
        let data = hex::decode(call["data"].as_str().unwrap()).unwrap();
        let entries = data[76..].chunks_exact(24);
        assert!(entries.remainder().is_empty() && entries.len() <= 120);
        assert_eq!(
            height(&call["gas"]),
            200_000 + 125_000 * entries.len() as u64
        );
        entries
            .flat_map(
                |e| match self.getter(Address::from_slice(&e[..20]), &e[20..]) {
                    Some(Answer::Word(w)) => [number(1), w].concat(),
                    _ => vec![0; 64],
                },
            )
            .collect()
    }
    /// The answers, and whether the gas ran out. `None` fails the whole request.
    fn aggregate(&self, data: &[u8]) -> Option<(Vec<u8>, bool)> {
        let calls = Vec::<(Address, bool, Bytes)>::abi_decode_validate(&data[4..]).unwrap();
        let mut drained = false;
        let answers = calls
            .iter()
            .map(|(to, _, data)| {
                if drained {
                    return Some((false, Bytes::new()));
                }
                if *to == MULTICALL {
                    let (inner, burned) = self.aggregate(data)?;
                    return Some(if burned {
                        (false, Bytes::new())
                    } else {
                        (true, inner.into())
                    });
                }
                let is = |signature: &str| data[..4] == keccak256(signature)[..4];
                let known = |a: Address| self.contracts.contains_key(&a);
                let answer = if is("balanceOf(address)") {
                    Some(Answer::Word(number(5)))
                } else if *to == FACTORY && is("getPool(address,address,uint24)") {
                    assert_eq!(data[4..36], WETH.into_word().0);
                    assert_eq!(data[36..68], USDG.into_word().0);
                    let listed = data[68..100] == number(100) && known(POOL);
                    (self.node != Node::NoListing)
                        .then(|| word(if listed { POOL } else { Address::ZERO }))
                } else {
                    self.getter(*to, data)
                };
                Some(match answer {
                    Some(Answer::Flood) => return None,
                    Some(Answer::Word(w)) => (true, Bytes::copy_from_slice(&w)),
                    Some(Answer::Burn) => {
                        drained = true;
                        (false, Bytes::new())
                    }
                    None => (false, Bytes::new()),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        Some((answers.abi_encode(), drained))
    }
}
impl Endpoint for Handle {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value, Failure> {
        let mut chain = self.0.borrow_mut();
        match method {
            "eth_getBlockByNumber" => {
                let n = if params[0] == "latest" {
                    chain.head
                } else {
                    height(&params[0])
                };
                Ok(chain.header(n))
            }
            "eth_getBlockByHash" => (FIRST - 100..=chain.head)
                .find(|&n| params[0] == chain.hash(n))
                .map(|n| chain.header(n))
                .ok_or(Failure::Unavailable),
            "eth_getLogs" => {
                let q = &params[0];
                Ok(chain
                    .logs
                    .iter()
                    .filter(|l| {
                        let n = height(&l["blockNumber"]);
                        if q["blockHash"].is_string() {
                            chain.hash(n) == q["blockHash"]
                        } else {
                            (height(&q["fromBlock"])..=height(&q["toBlock"])).contains(&n)
                        }
                    })
                    .cloned()
                    .collect())
            }
            "eth_call" => {
                chain.state_reads += 1;
                let head = json!({"blockHash":chain.hash(chain.head),"requireCanonical":true});
                match chain.node {
                    Node::Silent => return Err(Failure::Unavailable),
                    Node::Refusing => return Err(Failure::TooLarge),
                    Node::Pruned if params[1] != head => return Err(Failure::Unavailable),
                    _ => (),
                }
                if params[0].get("to").is_none() {
                    return Ok(json!(hex::encode_prefixed(chain.fields(&params[0]))));
                }
                let data = hex::decode(params[0]["data"].as_str().unwrap()).unwrap();
                let (answer, _) = chain.aggregate(&data).ok_or(Failure::TooLarge)?;
                Ok(json!(hex::encode_prefixed(answer)))
            }
            _ => panic!("unexpected {method}"),
        }
    }
}

fn settings(chain: i16) -> Settings {
    Settings {
        refresh_ms: 5000.try_into().unwrap(),
        verification: Limits {
            members: 200.try_into().unwrap(),
            gas: 500_000.try_into().unwrap(),
            batch: 200.try_into().unwrap(),
            rejected: 1000.try_into().unwrap(),
            ttl_ms: 86_400_000.try_into().unwrap(),
        },
        chain,
        bound: 4000.try_into().unwrap(),
        max_span: 100.try_into().unwrap(),
        capacity: 8.try_into().unwrap(),
        ttl_ms: 60_000.try_into().unwrap(),
        stop_ms: 50_000.try_into().unwrap(),
        margin: 0,
        span_step: 1,
    }
}
const LEASE: Lease<'static> = Lease {
    scope: "robinhood",
    holder: "pools",
};
async fn connect(role: &str) -> PgConnection {
    let config = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<PgConnectOptions>()
        .unwrap();
    assert!(matches!(config.get_host(), "localhost" | "127.0.0.1"));
    assert!(config.get_database().unwrap().starts_with("t_"));
    PgConnection::connect_with(&config.options([("role", role)]))
        .await
        .unwrap()
}
struct World {
    db: PgConnection,
    chain: Rc<RefCell<Chain>>,
    source: Source<Handle>,
    settings: Settings,
    now: u64,
}
impl World {
    async fn new() -> Self {
        let mut db = connect("indexer").await;
        let no =
            sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE caip2='eip155:4663'")
                .fetch_one(&mut db)
                .await
                .unwrap();
        let chain = Rc::new(RefCell::new(Chain::new()));
        let source = Source::new(
            vec![Handle(chain.clone())],
            plan("eip155:4663").unwrap().live,
            100,
            512.try_into().unwrap(),
        )
        .unwrap()
        .sparse();
        Self {
            db,
            chain,
            source,
            settings: settings(no),
            now: 1,
        }
    }
    /// A process that starts at the committed cursor, or at the head without one.
    async fn start(&mut self) -> Runner {
        LEASE.release(&mut self.db).await.unwrap();
        sqlx::query("SELECT pg_sleep(0.01)")
            .execute(&mut self.db)
            .await
            .unwrap();
        Runner::start(&mut self.db, &mut self.source, &LEASE, &self.settings, || 0)
            .await
            .unwrap()
            .unwrap()
    }
    async fn step(&mut self, runner: &mut Runner) -> Result<Step, Error> {
        let now = self.now;
        runner
            .step(&mut self.db, &mut self.source, &self.settings, || now)
            .await
    }
    fn advance(&self, head: u64) {
        self.chain.borrow_mut().head = head;
    }
    async fn begin(&mut self) -> Runner {
        let runner = self.start().await;
        self.advance(LAST);
        runner
    }
    async fn count(&mut self, table: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
            .fetch_one(&mut self.db)
            .await
            .unwrap()
    }
    async fn cursor(&mut self) -> i64 {
        sqlx::query_scalar("SELECT cursor_block FROM network.checkpoints WHERE dataset='swaps'")
            .fetch_one(&mut self.db)
            .await
            .unwrap()
    }
    /// Emitter, count, first and last block of the logs passed over.
    async fn skipped(&mut self) -> Vec<(String, i64, i64, i64)> {
        let mut owner = connect("postgres").await;
        sqlx::query_as(
            "SELECT raw->>'emitter',(raw->>'logs')::bigint,(raw->>'firstBlock')::bigint,(raw->>'lastBlock')::bigint
            FROM network.quarantine WHERE reason='emitter-unanswered' ORDER BY key",
        )
        .fetch_all(&mut owner)
        .await
        .unwrap()
    }
    /// A new process that has to read everything from the first block again.
    async fn rewind(&mut self) -> Runner {
        let start = self.chain.borrow().hash(FIRST - 1);
        sqlx::query(
            "UPDATE network.checkpoints SET cursor_block=$1,cursor_hash=$2 WHERE dataset='swaps'",
        )
        .bind(FIRST as i64 - 1)
        .bind(hex::decode(start).unwrap())
        .execute(&mut self.db)
        .await
        .unwrap();
        self.start().await
    }
    async fn swaps(&mut self) -> Vec<(i64, i32, String, String, i32)> {
        sqlx::query_as(
            "SELECT block_number,event_index,amount0::text,amount1::text,tick
            FROM market.swaps ORDER BY block_number,event_index",
        )
        .fetch_all(&mut self.db)
        .await
        .unwrap()
    }
    async fn pool(&mut self) -> Value {
        let row: String = sqlx::query_scalar(
            "SELECT (to_jsonb(p)||jsonb_build_object('t0',encode(a.address,'hex'),'t1',encode(b.address,'hex'),
                'factory',encode(c.address,'hex')))::text
            FROM market.pools p JOIN asset.tokens a ON a.token_id=p.token0_id JOIN asset.tokens b ON b.token_id=p.token1_id
            JOIN dex.contracts c ON c.deployment_id=p.deployment_id AND c.role='factory'")
            .fetch_one(&mut self.db).await.unwrap();
        serde_json::from_str(&row).unwrap()
    }
    async fn depth(&mut self) -> (String, String, String) {
        sqlx::query_as("SELECT state,reason,points::text FROM market.pool_depth")
            .fetch_one(&mut self.db)
            .await
            .unwrap()
    }
    /// Every row the events wrote, without the clock columns.
    async fn rows(&mut self) -> Vec<String> {
        // The indexer only inserts into the outbox, so read as the owner.
        let mut owner = connect("postgres").await;
        let mut all = vec![];
        for table in [
            "market.pools",
            "market.pairs",
            "market.swaps",
            "market.pool_state",
            "market.pool_depth",
            "market.candles_ltf",
            "market.candles_htf",
            "market.candle_coverage",
            "asset.tokens",
            "system.outbox",
        ] {
            let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT '{table} '||(to_jsonb(t)-'created_at'-'decided_at')::text FROM {table} t ORDER BY 1"
            )))
            .fetch_all(&mut owner)
            .await
            .unwrap();
            all.extend(rows);
        }
        all
    }
}
fn expected(n: usize) -> Vec<(i64, i32, String, String, i32)> {
    SWAPS[..n]
        .iter()
        .map(|s| (s.0, s.1, s.2.into(), s.3.into(), s.4))
        .collect()
}
fn unavailable() -> (String, String, String) {
    (
        "unavailable".into(),
        "incomplete-history".into(),
        "[]".into(),
    )
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn eight_swaps() {
    let mut w = World::new().await;
    let mut runner = w.begin().await;
    let Step::Committed { batch, quarantined } = w.step(&mut runner).await.unwrap() else {
        panic!("expected a commit")
    };
    assert_eq!((batch.swaps.len(), batch.skipped, quarantined), (8, 0, 0));
    assert_eq!(w.swaps().await, expected(8));
    assert_eq!(w.cursor().await, LAST as i64);
    // Two rounds name the pool, one more reads its balances.
    assert_eq!(w.chain.borrow().state_reads, 3);
    let facts: Vec<(String, i64, String, String)> = sqlx::query_as(
        "SELECT liquidity::text,fee_ppb::bigint,'0x'||encode(block_hash,'hex'),'0x'||encode(tx_hash,'hex')
        FROM market.swaps ORDER BY block_number,event_index",
    )
    .fetch_all(&mut w.db)
    .await
    .unwrap();
    for (row, log) in facts.iter().zip(&w.chain.borrow().logs) {
        assert_eq!((row.0.as_str(), row.1), (LIQUIDITY, 100_000));
        assert_eq!(row.2, log["blockHash"]);
        assert_eq!(row.3, log["transactionHash"]);
    }
    let pool = w.pool().await;
    for (field, value) in [
        ("pool_ref_hex", json!(hex::encode(POOL))),
        ("t0", json!(hex::encode(WETH))),
        ("t1", json!(hex::encode(USDG))),
        ("factory", json!(hex::encode(FACTORY))),
        ("fee_ppb", json!(100_000)),
        ("tick_spacing", json!(1)),
        ("status", json!("verified")),
        ("created_block", Value::Null),
        ("created_on_chain_at", Value::Null),
        ("observed_block", json!(FIRST)),
        ("verified_block", json!(LAST)),
    ] {
        assert_eq!(pool[field], value, "{field}");
    }
    let tip = w.chain.borrow().hash(LAST);
    assert_eq!(pool["verified_hash"], tip.replacen("0x", "\\x", 1));
    let state: (i64, i32, String, String) = sqlx::query_as(
        "SELECT block_number,tick,liquidity::text,sqrt_price::text FROM market.pool_state",
    )
    .fetch_one(&mut w.db)
    .await
    .unwrap();
    assert_eq!(
        state,
        (
            149476681,
            -202932,
            LIQUIDITY.into(),
            "3108188566907368318362930".into()
        )
    );
    assert_eq!(w.depth().await, unavailable());
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn replay() {
    let mut w = World::new().await;
    let mut runner = w.begin().await;
    w.step(&mut runner).await.unwrap();
    let before = w.rows().await;
    assert_eq!(w.swaps().await, expected(8));
    let start = w.chain.borrow().hash(FIRST - 1);
    sqlx::query(
        "UPDATE network.checkpoints SET cursor_block=$1,cursor_hash=$2 WHERE dataset='swaps'",
    )
    .bind(FIRST as i64 - 1)
    .bind(hex::decode(start).unwrap())
    .execute(&mut w.db)
    .await
    .unwrap();
    let mut again = w.start().await;
    let Step::Committed { batch, .. } = w.step(&mut again).await.unwrap() else {
        panic!("expected a commit")
    };
    assert_eq!(batch.swaps.len(), 8);
    assert_eq!(w.rows().await, before);
    assert_eq!(w.cursor().await, LAST as i64);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn foreign() {
    let [burner, silent, other, impostor] = [0x01, 0x02, 0x03, 0x04].map(Address::repeat_byte);
    let mut w = World::new().await;
    {
        let mut chain = w.chain.borrow_mut();
        let mut claims = chain.contracts[&POOL].clone();
        chain.contracts.insert(impostor, claims.clone());
        claims.insert("factory()", word(Address::repeat_byte(9)));
        chain.contracts.insert(other, claims);
        chain
            .contracts
            .insert(burner, BTreeMap::from([("factory()", Answer::Burn)]));
        chain.contracts.insert(silent, BTreeMap::new());
        for (n, emitter) in [burner, silent, other, impostor].into_iter().enumerate() {
            chain.copy(emitter, 0, 40 + n as u64);
            chain.copy(emitter, 5, 40 + n as u64);
        }
    }
    let mut runner = w.begin().await;
    w.advance(FIRST);
    w.step(&mut runner).await.unwrap();
    // The first in the call spends its gas. The real pool behind it is still found.
    assert_eq!(w.count("market.pools").await, 1);
    assert_eq!(w.pool().await["pool_ref_hex"], hex::encode(POOL));
    assert_eq!(w.swaps().await, expected(1));
    // Getters, one batch for the silent ones asked alone, listings, balances.
    let reads = w.chain.borrow().state_reads;
    w.advance(LAST);
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(8));
    assert_eq!(w.count("market.pools").await, 1);
    // None of the four is asked again.
    assert!(w.chain.borrow().state_reads <= reads + 1);
    assert_eq!(w.cursor().await, LAST as i64);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn unresolved() {
    let mut w = World::new().await;
    let mut runner = w.begin().await;
    for (node, reason) in [
        (Node::Silent, "pool identity read failed"),
        (Node::Refusing, "pool did not answer"),
        (Node::NoListing, "factory did not answer"),
    ] {
        w.chain.borrow_mut().node = node;
        let result = w.step(&mut runner).await;
        assert!(
            matches!(result, Err(Error::Invalid(r)) if r == reason),
            "{reason}"
        );
        assert_eq!(w.cursor().await, FIRST as i64 - 1);
        for table in ["market.pools", "market.swaps", "market.pool_state"] {
            assert_eq!(w.count(table).await, 0, "{table}");
        }
        runner = w.start().await;
    }
    w.chain.borrow_mut().node = Node::Healthy;
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(8));
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn pruned() {
    let mut w = World::new().await;
    let mut runner = w.begin().await;
    w.advance(LAST + 50);
    w.chain.borrow_mut().node = Node::Pruned;
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(8));
    let pool = w.pool().await;
    assert_eq!(pool["observed_block"], json!(FIRST));
    assert_eq!(pool["verified_block"], json!(LAST + 50));
}

/// Mint of 1000 over ticks -202940 to -202920 in the last block.
fn mint() -> Value {
    let tick = |n: i32| {
        let mut word = [255u8; 32];
        word[28..].copy_from_slice(&n.to_be_bytes());
        hex::encode_prefixed(word)
    };
    let data = [number(1), number(1000), number(1), number(1)].concat();
    json!({"address":POOL,"blockNumber":format!("{:#x}",LAST-1),"blockTimestamp":format!("{:#x}",Chain::time(LAST-1)),
        "transactionHash":hex::encode_prefixed([7u8;32]),"transactionIndex":"0x0","logIndex":"0x0",
        "topics":["0x7a53080ba414158be7ec69b987b5fb7d07dee101fe85488f0853ae16239d0bde",
            hex::encode_prefixed(number(1)),tick(-202940),tick(-202920)],
        "data":hex::encode_prefixed(data),"blockHash":hex::encode_prefixed([0x77u8;32])})
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn reorg() {
    let mut w = World::new().await;
    w.chain.borrow_mut().logs.push(mint());
    let mut runner = w.begin().await;
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.count("market.pool_depth_changes").await, 1);
    assert_eq!(w.depth().await, unavailable());
    // The branch leaves after the fifth swap: the pool was seen before it.
    {
        let mut chain = w.chain.borrow_mut();
        chain.logs.truncate(5);
        chain.fork = 149_476_650;
        chain.head = LAST + 1;
    }
    assert!(matches!(
        w.step(&mut runner).await.unwrap(),
        Step::RolledBack(_)
    ));
    assert_eq!(w.swaps().await, expected(5));
    assert_eq!(w.pool().await["observed_block"], json!(FIRST));
    assert_eq!(w.count("market.pool_depth_changes").await, 0);
    assert_eq!(w.depth().await, unavailable());
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(5));
    assert!(w.count("market.swap_minutes").await > 0);
    // Now every block that held one of its events is gone.
    {
        let mut chain = w.chain.borrow_mut();
        chain.logs.clear();
        chain.fork = FIRST;
        chain.head = LAST + 2;
    }
    assert!(matches!(
        w.step(&mut runner).await.unwrap(),
        Step::RolledBack(_)
    ));
    for table in [
        "market.pools",
        "market.swaps",
        "market.swap_minutes",
        "market.pool_state",
        "market.pool_depth",
        "market.candles_ltf",
        "market.candles_htf",
        "market.candle_coverage",
    ] {
        assert_eq!(w.count(table).await, 0, "{table}");
    }
    assert_eq!(w.cursor().await, FIRST as i64 - 1);
    // One swap lands again on the new branch, and names the pool afresh.
    {
        let mut chain = w.chain.borrow_mut();
        let mut log: Value =
            serde_json::from_str::<Vec<Value>>(include_str!("../fixtures/robinhood-v3-swaps.json"))
                .unwrap()
                .remove(1);
        log["blockHash"] = json!(chain.hash(FIRST + 1));
        chain.logs.push(log);
    }
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(2)[1..]);
    assert_eq!(w.pool().await["observed_block"], json!(FIRST + 1));
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn reorg_keeps_named_pool() {
    let mut w = World::new().await;
    let mut runner = w.begin().await;
    w.step(&mut runner).await.unwrap();
    let mut owner = connect("postgres").await;
    sqlx::query(
        "INSERT INTO market.positions(chain_no,variant_id,position_model,pool_id,position_ref,owner,status,block_number)
        SELECT chain_no,variant_id,'nft',pool_id,'\\x01',decode(repeat('04',20),'hex'),'open',$1 FROM market.pools",
    )
    .bind(LAST as i64)
    .execute(&mut owner)
    .await
    .unwrap();
    {
        let mut chain = w.chain.borrow_mut();
        chain.logs.clear();
        chain.fork = FIRST;
        chain.head = LAST + 1;
    }
    assert!(matches!(
        w.step(&mut runner).await.unwrap(),
        Step::RolledBack(_)
    ));
    assert_eq!(w.count("market.swaps").await, 0);
    let pool = w.pool().await;
    assert_eq!(pool["pool_ref_hex"], hex::encode(POOL));
    assert_eq!(pool["observed_block"], Value::Null);
    assert_eq!(pool["verified_block"], Value::Null);
}

/// Every getter of this contract floods its caller.
fn flood() -> BTreeMap<&'static str, Answer> {
    [
        "factory()",
        "token0()",
        "token1()",
        "fee()",
        "tickSpacing()",
        "stable()",
    ]
    .map(|name| (name, Answer::Flood))
    .into()
}
/// `n` such contracts, each with a log in the first swap's block and in the sixth's.
fn crowd(chain: &mut Chain, n: u64) -> Vec<Address> {
    let emitters = (0..n)
        .map(|i| Address::from_word(number(0x1000 + i).into()))
        .collect::<Vec<_>>();
    for (i, &emitter) in emitters.iter().enumerate() {
        chain.contracts.insert(emitter, flood());
        chain.copy(emitter, 0, 100 + i as u64);
        chain.copy(emitter, 5, 100 + i as u64);
    }
    emitters
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn unanswered_beside_pool() {
    let mut w = World::new().await;
    let emitter = crowd(&mut w.chain.borrow_mut(), 1)[0]
        .to_string()
        .to_lowercase();
    let mut runner = w.begin().await;
    w.advance(FIRST);
    let Step::Committed { batch, .. } = w.step(&mut runner).await.unwrap() else {
        panic!("expected a commit")
    };
    assert_eq!((batch.swaps.len(), batch.skipped), (1, 1));
    let first = FIRST as i64;
    assert_eq!(w.skipped().await, [(emitter.clone(), 1, first, first)]);
    let reads = w.chain.borrow().state_reads;
    w.advance(LAST);
    w.step(&mut runner).await.unwrap();
    // Neither contract is asked again.
    assert_eq!(w.chain.borrow().state_reads, reads);
    assert_eq!(w.swaps().await, expected(8));
    assert_eq!(w.count("market.pools").await, 1);
    assert_eq!(w.pool().await["pool_ref_hex"], hex::encode(POOL));
    assert_eq!(w.cursor().await, LAST as i64);
    let all = [(emitter.clone(), 2, first, 149476680)];
    assert_eq!(w.skipped().await, all);
    // The same blocks again count nothing twice.
    let mut runner = w.rewind().await;
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.cursor().await, LAST as i64);
    assert_eq!(w.skipped().await, all);
    // A log of the branch that replaces them is counted.
    {
        let mut chain = w.chain.borrow_mut();
        chain.fork = 149_476_650;
        chain.head = LAST + 1;
        let hash = chain.hash(149_476_680);
        chain
            .logs
            .retain(|l| height(&l["blockNumber"]) < 149_476_650);
        chain.copy(emitter.parse().unwrap(), 0, 100);
        let log = chain.logs.last_mut().unwrap();
        log["blockNumber"] = json!(format!("{:#x}", 149_476_680));
        log["blockTimestamp"] = json!(format!("{:#x}", Chain::time(149_476_680)));
        log["blockHash"] = json!(hash);
    }
    assert!(matches!(
        w.step(&mut runner).await.unwrap(),
        Step::RolledBack(_)
    ));
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(5));
    assert_eq!(w.skipped().await, [(emitter, 3, first, 149476680)]);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn unanswered_and_node_failure() {
    let mut w = World::new().await;
    crowd(&mut w.chain.borrow_mut(), 1);
    let mut runner = w.begin().await;
    // Down, limited, or without the state of the block: none is held against a contract.
    for node in [Node::Silent, Node::Refusing, Node::NoListing] {
        w.chain.borrow_mut().node = node;
        assert!(w.step(&mut runner).await.is_err());
        assert_eq!(w.cursor().await, FIRST as i64 - 1);
        assert_eq!(w.count("market.pools").await, 0);
        assert_eq!(w.skipped().await, []);
        runner = w.start().await;
    }
    w.chain.borrow_mut().node = Node::Healthy;
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(8));
    assert_eq!(w.skipped().await.len(), 1);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn unanswered_asked_again() {
    let mut w = World::new().await;
    w.settings.verification.ttl_ms = 1000.try_into().unwrap();
    let real = w.chain.borrow().contracts[&POOL].clone();
    w.chain.borrow_mut().contracts.insert(POOL, flood());
    let mut runner = w.begin().await;
    w.advance(FIRST + 3);
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.count("market.pools").await, 0);
    let skipped = [(
        hex::encode_prefixed(POOL),
        5,
        FIRST as i64,
        FIRST as i64 + 3,
    )];
    assert_eq!(w.skipped().await, skipped);
    w.chain.borrow_mut().contracts.insert(POOL, real);
    w.now = 2000;
    w.advance(LAST);
    w.step(&mut runner).await.unwrap();
    assert_eq!(w.swaps().await, expected(8)[5..]);
    assert_eq!(w.pool().await["observed_block"], json!(149476680));
    // What was passed over before stays on record.
    assert_eq!(w.skipped().await, skipped);
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn many_unanswered() {
    let mut w = World::new().await;
    crowd(&mut w.chain.borrow_mut(), 449);
    let mut runner = w.begin().await;
    w.step(&mut runner).await.unwrap();
    // 450 emitters at 20 a request, in groups of 200, then the listing and the balances.
    assert_eq!(w.chain.borrow().state_reads, 10 + 10 + 3 + 1 + 1);
    assert_eq!(w.swaps().await, expected(8));
    assert_eq!(w.count("market.pools").await, 1);
    assert_eq!(w.cursor().await, LAST as i64);
    let skipped = w.skipped().await;
    assert_eq!(skipped.len(), 449);
    assert!(skipped.iter().all(|s| s.1 == 2));
}
