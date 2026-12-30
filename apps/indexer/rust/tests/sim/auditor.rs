use super::*;
use alloy_primitives::hex;
use invictus_indexer::{
    audit::{Queue, Range},
    evm::{Endpoint, Failure, Source},
    publish,
    runner::{AuditPolicy, AuditResult, Cycle, Runner, Settings, Step},
};
use serde_json::{Value, json};

struct Fake {
    log: Value,
    tip: Block,
    answers: bool,
    offline: bool,
}
impl Endpoint for Fake {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value, Failure> {
        if self.offline {
            return Err(Failure::Unavailable);
        }
        match method {
            "eth_call" => {
                use alloy_primitives::{Address, Bytes};
                use alloy_sol_types::SolValue;
                let deployment = invictus_indexer::evm::plan("eip155:4663").unwrap();
                let factory = deployment
                    .sources
                    .iter()
                    .find(|(_, r)| *r == "uniswap/v3/factory")
                    .unwrap()
                    .0;
                let pool = self.log["address"]
                    .as_str()
                    .unwrap()
                    .parse::<Address>()
                    .unwrap();
                if params[0].get("to").is_none() {
                    // The getters of one pool: a flag before each word.
                    let mut answered = [0; 32];
                    answered[31] = 1;
                    let words = [
                        factory.into_word().0,
                        Address::repeat_byte(1).into_word().0,
                        Address::repeat_byte(2).into_word().0,
                        [0; 32],
                        [0; 32],
                        [0; 32],
                    ];
                    let answer = words.map(|w| [answered, w].concat()).concat();
                    return Ok(json!(hex::encode_prefixed(answer)));
                }
                let items = vec![(true, Bytes::copy_from_slice(pool.into_word().as_slice()))];
                Ok(json!(hex::encode_prefixed(items.abi_encode())))
            }
            "eth_getBlockByNumber" => {
                let block = params[0].as_str().unwrap();
                if block == "latest" {
                    return Ok(
                        json!({"number":format!("{:#x}",self.tip.height+1),"hash":hex::encode_prefixed([8u8;32]),
                        "parentHash":hex::encode_prefixed(self.tip.hash),"timestamp":"0x6b49d21f","logsBloom":hex::encode_prefixed([0u8;256])}),
                    );
                }
                let hash = if block == format!("{:#x}", self.tip.height) {
                    json!(hex::encode_prefixed(self.tip.hash))
                } else {
                    self.log["blockHash"].clone()
                };
                Ok(
                    json!({"number":block,"hash":hash,"parentHash":hex::encode_prefixed([0u8;32]),"timestamp":format!("{:#x}",self.log["blockTimestamp"].as_u64().unwrap()),"logsBloom":hex::encode_prefixed([255u8;256])}),
                )
            }
            "eth_getLogs" => Ok(if self.answers {
                json!([self.log])
            } else {
                json!([])
            }),
            "eth_getTransactionReceipt" => Ok(
                json!({"blockHash":if self.answers{self.log["blockHash"].clone()}else{json!(hex::encode_prefixed([1u8;32]))}}),
            ),
            _ => Err(Failure::Invalid),
        }
    }
}
pub async fn replay(
    db: &mut PgConnection,
    tip: Block,
    publish: &publish::Settings<'_>,
    port: &mut impl publish::Port,
) {
    let mut outer = db.begin().await.unwrap();
    let raws: Value = serde_json::from_str(include_str!(
        "../../../../../packages/db/tests/fixtures/robinhood-swaps.json"
    ))
    .unwrap();
    let mut log = raws[0]["log"].clone();
    let height = log["blockNumber"].as_u64().unwrap();
    for field in ["blockNumber", "logIndex", "transactionIndex"] {
        log[field] = json!(format!("{:#x}", log[field].as_u64().unwrap()));
    }
    let source = |answers, offline| {
        let topic = hex::decode_to_array(log["topics"][0].as_str().unwrap()).unwrap();
        Source::new(
            vec![Fake {
                log: log.clone(),
                tip,
                answers,
                offline,
            }],
            [topic].into(),
            1,
            1.try_into().unwrap(),
        )
        .unwrap()
    };
    let mut live = source(true, false);
    let lease = Lease {
        scope: "robinhood",
        holder: "audit",
    };
    let settings = Settings {
        refresh_ms: 5000.try_into().unwrap(),
        verification: invictus_indexer::evm::Limits {
            members: 200.try_into().unwrap(),
            gas: 500000.try_into().unwrap(),
            batch: 200.try_into().unwrap(),
            rejected: 100000.try_into().unwrap(),
            ttl_ms: 86400000.try_into().unwrap(),
        },
        chain: 7,
        bound: 64.try_into().unwrap(),
        max_span: 1.try_into().unwrap(),
        capacity: 2.try_into().unwrap(),
        ttl_ms: 10000.try_into().unwrap(),
        stop_ms: 5000.try_into().unwrap(),
        margin: 0,
        span_step: 1,
    };
    let policy = AuditPolicy {
        span: 1.try_into().unwrap(),
        lag: 0,
        retry_ms: 5.try_into().unwrap(),
    };
    let mut runner = Runner::start(&mut outer, &mut live, &lease, &settings, || 0)
        .await
        .unwrap()
        .unwrap();
    let range = Range {
        from: height,
        to: height,
        mode: "range".to_owned(),
    };
    runner.queue = Queue::new(settings.capacity);
    runner.queue.push(range.clone());
    let audit = runner
        .audit_step(
            &mut outer,
            &mut live,
            &mut source(false, true),
            &policy,
            || 1,
        )
        .await
        .unwrap();
    assert!(matches!(audit, AuditResult::Retry(_)));
    assert_eq!(runner.queue.oldest(), Some(height));
    let removed = runner
        .audit_step(
            &mut outer,
            &mut live,
            &mut source(false, false),
            &policy,
            || 6,
        )
        .await
        .unwrap();
    assert!(
        matches!(removed, AuditResult::Compared { removed: 1, .. }),
        "{removed:?}"
    );
    let count = || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM market.swaps WHERE block_number=$1")
            .bind(i64::try_from(height).unwrap())
    };
    assert_eq!(count().fetch_one(&mut *outer).await.unwrap(), 0);
    runner.queue.push(range);
    let repaired = runner
        .audit_step(
            &mut outer,
            &mut live,
            &mut source(true, false),
            &policy,
            || 7,
        )
        .await
        .unwrap();
    assert!(
        matches!(repaired, AuditResult::Compared { repaired: 1, .. }),
        "{repaired:?}"
    );
    assert_eq!(count().fetch_one(&mut *outer).await.unwrap(), 1);
    runner
        .renew(&mut outer, &lease, &settings, || 8)
        .await
        .unwrap();
    let mut peer = source(false, true);
    let (step, audit) = runner
        .cycle(
            &mut outer,
            &settings,
            Cycle {
                live: &mut live,
                audit: &mut peer,
                policy: &policy,
                publish,
                port,
            },
            || 9,
        )
        .await
        .unwrap();
    assert!(matches!(step,Step::Committed{batch,..} if batch.swaps.is_empty()));
    assert!(matches!(audit, AuditResult::Retry(_)));
    assert_eq!(runner.cursor.tip.unwrap().height, tip.height + 1);
    assert!(matches!(
        runner
            .step(&mut outer, &mut live, &settings, || 10)
            .await
            .unwrap(),
        Step::Idle
    ));
    assert!(
        runner
            .step(&mut outer, &mut live, &settings, || 5008)
            .await
            .is_err()
    );
    assert_eq!(
        runner.state.phase,
        invictus_indexer::runtime::Phase::Draining
    );
    lease.release(&mut outer).await.unwrap();
    use invictus_indexer::{
        runner::{Databases, Service, Status},
        runtime::{Limits, Phase},
    };
    let data: Value = serde_json::from_str(include_str!("../fixtures/restarts.json")).unwrap();
    let mut limits: Limits = serde_json::from_value(data["settings"].clone()).unwrap();
    limits.lease_stop_ms = settings.stop_ms.get();
    limits.lease_renew_ms = 2000;
    limits.lease_ttl_ms = settings.ttl_ms.get();
    let service = Service {
        lease,
        settings: &settings,
        runtime: &limits,
        coalesce_ms: 1.try_into().unwrap(),
    };
    let renewals = sqlx::PgPool::connect_with(container_config())
        .await
        .unwrap();
    let stopped = std::cell::Cell::new(false);
    let stop = std::future::poll_fn(|_| {
        if stopped.get() {
            std::task::Poll::Ready(())
        } else {
            std::task::Poll::Pending
        }
    });
    let phase = service
        .run(
            Databases {
                work: &mut outer,
                lease: &renewals,
                executor: &tokio::runtime::Handle::current(),
            },
            Cycle {
                live: &mut live,
                audit: &mut peer,
                policy: &policy,
                publish,
                port,
            },
            || 11,
            || 0.5,
            stop,
            |s| match s {
                Status::Started => (),
                Status::Processed(Step::Idle, _) => stopped.set(true),
                Status::Crash(e, _) | Status::Halted(e) => panic!("unexpected crash {e:?}"),
                _ => panic!("expected an idle chain"),
            },
        )
        .await
        .unwrap();
    assert_eq!(phase, Phase::Draining);
    assert!(
        service
            .lease
            .acquire(&mut outer, settings.ttl_ms)
            .await
            .unwrap()
    );
    outer.rollback().await.unwrap();
}
