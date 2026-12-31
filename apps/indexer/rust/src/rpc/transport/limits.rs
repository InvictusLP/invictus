//! A node that refuses wide log ranges and large calls, answered over the real
//! route. The logs are eight recorded Robinhood swaps of one old pool.
use super::*;
use crate::{
    evm::{Failure, Limits, Read, Source, plan},
    fork::Block,
    runner::{AuditPolicy, Cycle, Databases, Runner, Service, Settings, Status, Step},
    runtime::{self, Phase},
    store::Lease,
};
use alloy_primitives::{Address, Bytes, address, hex};
use alloy_sol_types::SolValue;
use std::sync::Mutex;

mod refusal;

const FIRST: u64 = 149_476_606;
const START: u64 = FIRST - 1;
const POOL: Address = address!("52e65b17fb6e5ba00ed806f37afcd2daa50271ca");
const FACTORY: Address = address!("1f7d7550b1b028f7571e69a784071f0205fd2efa");
const TOKENS: [Address; 2] = [
    address!("0bd7d308f8e1639fab988df18a8011f41eacad73"),
    address!("5fc5360d0400a0fd4f2af552add042d716f1d168"),
];
/// What robinhood.drpc.org answers, with HTTP 400, over 101 blocks.
const RANGE: &str = "ranges over 100 blocks are not supported on free plan";

struct Node {
    head: u64,
    logs: Vec<Value>,
    /// Blocks one request may name.
    range: u64,
    refusal: (u16, i64, &'static str),
    fail_from: Option<u64>,
    empty: Vec<(u64, u64)>,
    rereads: Vec<Value>,
    fail_reread: bool,
    /// Gas one call really gets, whatever it asks for.
    gas: u64,
    asked: Vec<u64>,
    calls: Vec<u64>,
}
fn height(v: &Value) -> u64 {
    u64::from_str_radix(&v.as_str().unwrap()[2..], 16).unwrap()
}
fn number(n: u64) -> [u8; 32] {
    let mut word = [0; 32];
    word[24..].copy_from_slice(&n.to_be_bytes());
    word
}
impl Node {
    fn new() -> Arc<Mutex<Self>> {
        let logs = include_str!("../../../tests/fixtures/robinhood-v3-swaps.json");
        Arc::new(Mutex::new(Self {
            head: START,
            logs: serde_json::from_str(logs).unwrap(),
            range: 101,
            refusal: (400, 35, RANGE),
            fail_from: None,
            empty: vec![],
            rereads: vec![],
            fail_reread: false,
            gas: u64::MAX,
            asked: vec![],
            calls: vec![],
        }))
    }
    fn hash(&self, n: u64) -> Value {
        let at = |l: &&Value| height(&l["blockNumber"]) == n;
        self.logs.iter().find(at).map_or_else(
            || json!(hex::encode_prefixed(number(n))),
            |l| l["blockHash"].clone(),
        )
    }
    fn answer(&mut self, method: &str, params: &Value) -> std::result::Result<Value, Value> {
        let q = &params[0];
        match method {
            "eth_getBlockByNumber" => {
                let n = if q == "latest" { self.head } else { height(q) };
                let hit = self.logs.iter().any(|l| height(&l["blockNumber"]) == n);
                let time = 0x6b3465a0
                    + match n {
                        ..149476680 => 0,
                        149476680 => 7,
                        149476681 => 8,
                        _ => 10,
                    };
                Ok(
                    json!({"number":format!("{n:#x}"),"hash":self.hash(n),"parentHash":self.hash(n-1),
                    "timestamp":format!("{time:#x}"),
                    "logsBloom":hex::encode_prefixed([if hit {255u8} else {0};256])}),
                )
            }
            "eth_getLogs" => {
                if let Some(hash) = q.get("blockHash") {
                    self.rereads.push(hash.clone());
                    if self.fail_reread {
                        return Err(json!({"code":-32000,"message":"block unavailable"}));
                    }
                    return Ok(self
                        .logs
                        .iter()
                        .filter(|l| l["blockHash"] == *hash)
                        .cloned()
                        .collect());
                }
                let (from, to) = (height(&q["fromBlock"]), height(&q["toBlock"]));
                self.asked.push(to - from + 1);
                if to - from >= self.range {
                    return Err(json!({"code":self.refusal.1,"message":self.refusal.2}));
                }
                if self.fail_from == Some(from) {
                    return Err(json!({"code":-32602,"message":"invalid block range params"}));
                }
                if self.empty.contains(&(from, to)) {
                    return Ok(json!([]));
                }
                let inside = |l: &&Value| (from..=to).contains(&height(&l["blockNumber"]));
                Ok(self.logs.iter().filter(inside).cloned().collect())
            }
            "eth_call" => {
                let gas = height(&q["gas"]);
                self.calls.push(gas);
                let data = hex::decode(q["data"].as_str().unwrap()).unwrap();
                if q.get("to").is_some() {
                    // Only the factory's listing and the balances are asked.
                    let calls = Vec::<(Address, bool, Bytes)>::abi_decode(&data[4..]).unwrap();
                    let word = Bytes::copy_from_slice(POOL.into_word().as_slice());
                    let answers = vec![(true, word); calls.len()].abi_encode();
                    return Ok(json!(hex::encode_prefixed(answers)));
                }
                if gas > self.gas {
                    return Err(json!({"code":3,"message":"execution reverted","data":"0x"}));
                }
                let own = [FACTORY, TOKENS[0], TOKENS[1]].map(|a| a.into_word().0);
                let own = [own[0], own[1], own[2], number(100), number(1)];
                let fields = data[76..].chunks_exact(24).enumerate().flat_map(|(i, e)| {
                    match own.get(i % 6).filter(|_| e[..20] == POOL[..]) {
                        Some(word) => [number(1), *word].concat(),
                        None => vec![0; 64],
                    }
                });
                Ok(json!(hex::encode_prefixed(fields.collect::<Vec<_>>())))
            }
            _ => panic!("unexpected {method}"),
        }
    }
}
fn responder(node: Arc<Mutex<Node>>) -> impl Fn(RequestPacket) -> TransportFut<'static> + Clone {
    move |packet| {
        let sent = serde_json::to_value(&packet).unwrap();
        let mut node = node.lock().unwrap();
        let mut status = 200;
        let mut reply = |r: &Value| match node.answer(r["method"].as_str().unwrap(), &r["params"]) {
            Ok(v) => json!({"jsonrpc":"2.0","id":r["id"],"result":v}),
            Err(e) => {
                if r["method"] == "eth_getLogs" {
                    status = node.refusal.0;
                }
                json!({"jsonrpc":"2.0","id":r["id"],"error":e})
            }
        };
        let body = match sent.as_array() {
            Some(many) => many.iter().map(&mut reply).collect(),
            None => reply(&sent),
        };
        let result = answer(&packet, status, body.to_string().as_bytes());
        Box::pin(async move { result })
    }
}
fn source(node: &Arc<Mutex<Node>>, max: u64) -> Source<Rpc> {
    routed(
        RpcClient::new(service_fn(responder(node.clone())), false),
        max,
    )
}
fn routed(client: RpcClient, max: u64) -> Source<Rpc> {
    let mut op = Operator::new("test".into(), "https://test.invalid".into()).unwrap();
    op.route = Some(Route {
        client,
        runtime: Handle::current(),
    });
    let rpc = Rpc::guarded(vec![op], false, 3, 3, Handle::current(), Arc::new(|| 1));
    let topics = plan("eip155:4663").unwrap().live;
    Source::new(vec![rpc], topics, max, 4000.try_into().unwrap())
        .unwrap()
        .sparse()
}
fn start() -> Block {
    Block {
        height: START,
        hash: number(START),
    }
}
/// The engine waits for the route, so it needs a thread of its own.
async fn engine(work: impl FnOnce() + Send + 'static) {
    tokio::task::spawn_blocking(work).await.unwrap();
}

#[tokio::test]
async fn a_refused_range_is_read_whole_in_narrower_ones() {
    let node = Node::new();
    let mut source = source(&node, 200);
    node.lock().unwrap().head = START + 500;
    engine(move || {
        let mut at = start();
        let mut heights = vec![];
        for _ in 0..4 {
            let Read::Ready { tip, logs } = source.read(at, 0, 10).unwrap() else {
                panic!("expected a range")
            };
            heights.extend(logs.iter().map(|l| l.at.height));
            at = tip;
        }
        assert_eq!(at.height, START + 500);
        assert_eq!(heights.len(), 8);
        // Asked too much once, then never again.
        assert_eq!(node.lock().unwrap().asked, [200, 100, 100, 100, 100, 100]);
        assert_eq!(source.limit(), Some(100));
        // An audit range is wider than any live one, and keeps to the same limit.
        node.lock().unwrap().asked.clear();
        let range = crate::follow::Range {
            from: FIRST,
            to: START + 400,
        };
        assert_eq!(source.audit_logs(range).unwrap().len(), 8);
        assert_eq!(node.lock().unwrap().asked, [100; 4]);
    })
    .await;
}

#[tokio::test]
async fn only_a_named_limit_narrows_a_range() {
    let cases = [
        ((400, 35, RANGE), Failure::TooWide, 8),
        (
            (200, -32701, "exceed maximum block range: 50000"),
            Failure::TooWide,
            8,
        ),
        (
            (400, -32601, "hex string without 0x prefix"),
            Failure::Unavailable,
            1,
        ),
        (
            (200, -32602, "invalid block range params"),
            Failure::Unavailable,
            1,
        ),
        (
            (400, 35, "invalid block range: limit must be positive"),
            Failure::Unavailable,
            1,
        ),
        (
            (400, 35, "too many requests for blocks"),
            Failure::Unavailable,
            1,
        ),
        (
            (200, -32005, "request quota exceeded for blocks"),
            Failure::Unavailable,
            1,
        ),
        ((400, 35, ""), Failure::Unavailable, 1),
        ((500, 35, RANGE), Failure::Unavailable, 1),
    ];
    for (refusal, failure, requests) in cases {
        let node = Node::new();
        let mut source = source(&node, 128);
        {
            let mut node = node.lock().unwrap();
            node.head = START + 128;
            node.refusal = refusal;
        }
        engine(move || {
            node.lock().unwrap().range = 0;
            assert_eq!(source.read(start(), 0, 1).unwrap_err(), failure);
            // Down to a single block at most, and nothing is learnt from that.
            assert_eq!(node.lock().unwrap().asked.len(), requests);
            assert_eq!(source.limit(), None);
        })
        .await;
    }
}

#[test]
fn a_refusal_keeps_only_a_fixed_reason_for_the_matching_request() {
    for (method, id, message, reason) in [
        ("eth_getLogs", 1, RANGE, "range"),
        ("eth_getLogs", 2, RANGE, ""),
        (
            "eth_getLogs",
            1,
            "invalid range: limit must be positive",
            "",
        ),
        ("eth_call", 1, RANGE, ""),
        ("eth_call", 1, "gas required exceeds allowance", "size"),
    ] {
        let request = alloy_json_rpc::Request::new(method, 1_u64.into(), json!([]));
        let packet = RequestPacket::Single(request.serialize().unwrap());
        let body =
            json!({"jsonrpc":"2.0","id":id,"error":{"code":35,"message":message,"data":"private"}})
                .to_string();
        let Err(TransportError::Transport(Kind::HttpError(error))) =
            answer(&packet, 400, body.as_bytes())
        else {
            panic!("expected HTTP refusal")
        };
        assert_eq!((error.status, error.body.as_str()), (400, reason));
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
        max_span: 200.try_into().unwrap(),
        capacity: 8.try_into().unwrap(),
        ttl_ms: 15_000.try_into().unwrap(),
        stop_ms: 10_000.try_into().unwrap(),
        margin: 0,
        span_step: 10,
    }
}
struct NoCache;
impl crate::publish::Port for NoCache {
    fn enabled(&self) -> bool {
        false
    }
    fn pipeline(
        &mut self,
        _: &[crate::publish::Command],
    ) -> std::result::Result<Vec<Option<String>>, &'static str> {
        Err("no cache")
    }
}
async fn stored(db: &sqlx::PgPool) -> (i64, i64, i64) {
    sqlx::query_as(
        "SELECT (SELECT cursor_block FROM network.checkpoints WHERE dataset='swaps'),
        (SELECT count(*) FROM market.swaps),(SELECT count(*) FROM market.pools)",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

async fn database() -> (sqlx::PgPool, Settings) {
    let config = std::env::var("INDEXER_TEST_CONTAINER")
        .unwrap()
        .parse::<sqlx::postgres::PgConnectOptions>()
        .unwrap();
    assert!(config.get_database().unwrap().starts_with("t_"));
    let db = sqlx::PgPool::connect_with(config.options([("role", "indexer")]))
        .await
        .unwrap();
    let chain = sqlx::query_scalar("SELECT chain_no FROM network.chains WHERE caip2='eip155:4663'")
        .fetch_one(&db)
        .await
        .unwrap();
    (db, settings(chain))
}

#[tokio::test]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn refusal_in_the_second_half_replays_both_halves() {
    let (db, settings) = database().await;
    let node = Node::new();
    let mut live = source(&node, 100);
    let handle = Handle::current();
    engine(move || {
        handle.block_on(async {
            let mut work = db.acquire().await.unwrap();
            let lease = Lease { scope: "robinhood", holder: "split" };
            let mut runner = Runner::start(&mut work, &mut live, &lease, &settings, || 1)
                .await.unwrap().unwrap();
            let checkpoint = || {
                sqlx::query_as::<_, (i64, Vec<u8>, i64)>(
                    "SELECT cursor_block,cursor_hash::bytea,revision FROM network.checkpoints WHERE dataset='swaps'",
                ).fetch_one(&db)
            };
            let before = checkpoint().await.unwrap();
            let expected = {
                let mut node = node.lock().unwrap();
                node.head = START + 100;
                node.range = 50;
                node.refusal = (400, 35, "ranges over 50 blocks are not supported on free plan");
                node.fail_from = Some(FIRST + 50);
                node.logs.iter().map(|log| {
                    (height(&log["blockNumber"]) as i64, height(&log["logIndex"]) as i32)
                }).collect::<Vec<_>>()
            };
            assert_eq!(expected.iter().filter(|(n, _)| *n <= (START + 50) as i64).count(), 5);
            assert_eq!(expected.len(), 8);
            let failed = runner.step(&mut work, &mut live, &settings, || 1).await;
            assert!(matches!(failed, Err(crate::store::Error::Invalid("range unavailable"))));
            assert_eq!(node.lock().unwrap().asked, [100, 50, 50]);
            assert_eq!(checkpoint().await.unwrap(), before);
            assert_eq!(stored(&db).await, (START as i64, 0, 0));

            node.lock().unwrap().fail_from = None;
            live.reset();
            let step = runner.step(&mut work, &mut live, &settings, || 1).await.unwrap();
            assert!(matches!(step, Step::Committed { .. }));
            assert_eq!(node.lock().unwrap().asked, [100, 50, 50, 100, 50, 50]);
            assert_eq!(stored(&db).await, ((START + 100) as i64, 8, 1));
            let keys = sqlx::query_as::<_, (i64, i32)>(
                "SELECT block_number,event_index FROM market.swaps ORDER BY block_number,event_index",
            ).fetch_all(&db).await.unwrap();
            assert_eq!(keys, expected);
        });
    })
    .await;
}

#[tokio::test]
#[ignore = "run via tests/pools.mjs in an isolated Testcontainer"]
async fn refusal_halts_before_the_cursor_and_a_restart_recovers() {
    let (db, settings) = database().await;
    let lease = || Lease {
        scope: "robinhood",
        holder: "limits",
    };
    let node = Node::new();
    // Twenty contracts in one field read. Only the pool is one.
    {
        let mut node = node.lock().unwrap();
        for i in 1..20u8 {
            let mut log = node.logs[0].clone();
            log["address"] = json!(Address::repeat_byte(i));
            log["logIndex"] = json!(format!("{:#x}", 100 + u64::from(i)));
            node.logs.push(log);
        }
    }
    let (mut live, mut audit) = (source(&node, 200), source(&node, 1000));
    let mut work = db.acquire().await.unwrap();
    let limits = runtime::Limits {
        backoff_min_ms: 100,
        backoff_max_ms: 1000,
        backoff_factor: 2,
        healthy_ms: 600_000,
        crash_limit: 5,
        crash_window_ms: 600_000,
        drain_timeout_ms: 1000,
        lease_ttl_ms: 15_000,
        lease_renew_ms: 5000,
        lease_stop_ms: 10_000,
    };
    let executor = Handle::current();
    let (pool, asked) = (db.clone(), node.clone());
    let thread = move || {
        let service = Service {
            lease: lease(),
            settings: &settings,
            runtime: &limits,
            coalesce_ms: 1.try_into().unwrap(),
        };
        let policy = AuditPolicy {
            soft_keys: 50_000,
            hard_keys: 100_000,
            max_spans: 50_000,
            lag: 1_000_000,
            span: 1000.try_into().unwrap(),
            retry_ms: 1000.try_into().unwrap(),
        };
        let publish = crate::publish::Settings {
            env: "test",
            length: 1,
            ttl: 1.try_into().unwrap(),
            concurrency: 1.try_into().unwrap(),
        };
        let handle = executor.clone();
        handle.block_on(async {
            // A chain never followed starts at the head, so the refusals follow.
            Runner::start(&mut work, &mut live, &lease(), &settings, || 1)
                .await
                .unwrap()
                .unwrap();
            lease().release(&mut work).await.unwrap();
            {
                let mut node = asked.lock().unwrap();
                node.head = START + 300;
                node.range = 0;
                node.refusal = (400, 35, "invalid block range params");
            }
            let mut reasons = vec![];
            let phase = service
                .run(
                    Databases {
                        work: &mut work,
                        lease: &pool,
                        executor: &executor,
                    },
                    Cycle {
                        live: &mut live,
                        audit: &mut audit,
                        policy: &policy,
                        publish: &publish,
                        port: &mut NoCache,
                    },
                    || 1,
                    || 0.0,
                    std::future::pending(),
                    |status| {
                        if let Status::Crash(e, _) | Status::Halted(e) = status {
                            assert!(matches!(
                                e,
                                crate::store::Error::Invalid("range unavailable")
                            ));
                            reasons.push(());
                        }
                    },
                )
                .await
                .unwrap();
            assert!(matches!(phase, Phase::Halted { .. }));
            assert_eq!(reasons.len(), 5);
            // One request a run, until the circuit opens at the fourth.
            assert_eq!(asked.lock().unwrap().asked, [200; 4]);
            assert_eq!(stored(&pool).await, (START as i64, 0, 0));

            // A new process, on a node that takes 101 blocks and 8,000,000 gas.
            let mut live = {
                let mut node = asked.lock().unwrap();
                (node.range, node.refusal, node.gas) = (101, (400, 35, RANGE), 8_000_000);
                (node.asked, node.calls) = (vec![], vec![]);
                drop(node);
                source(&asked, 200)
            };
            let mut runner = Runner::start(&mut work, &mut live, &lease(), &settings, || 1)
                .await
                .unwrap()
                .unwrap();
            for tip in [200, 300] {
                let step = runner.step(&mut work, &mut live, &settings, || 1).await;
                assert!(matches!(step.unwrap(), Step::Committed { .. }));
                assert_eq!(stored(&pool).await, ((START + tip) as i64, 8, 1));
            }
            let node = asked.lock().unwrap();
            assert_eq!(node.asked, [200, 100, 100, 100]);
            // Twenty pools were refused, then ten and ten were read.
            assert_eq!(node.calls[..3], [15_200_000, 7_700_000, 7_700_000]);
        });
    };
    engine(thread).await;
}
