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
    page: Option<Vec<Value>>,
    pending: bool,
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
                        alloy_primitives::U256::from(3000).to_be_bytes(),
                        alloy_primitives::U256::from(60).to_be_bytes(),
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
            "eth_getLogs" if self.page.is_some() => Ok(json!(self.page)),
            "eth_getLogs" => Ok(if self.answers {
                json!([self.log])
            } else {
                json!([])
            }),
            "eth_getTransactionReceipt" if self.pending => Ok(Value::Null),
            "eth_getTransactionReceipt" if !self.answers && self.page.is_some() => Ok(json!({
                "transactionHash":params[0],"blockNumber":format!("{:#x}", self.tip.height),
                "blockHash":hex::encode_prefixed(self.tip.hash)
            })),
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
                page: None,
                pending: false,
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
    for (warm, total) in [(31, 32), (101, 104)] {
        let mut trial = db.begin().await.unwrap();
        sqlx::query("INSERT INTO network.checkpoints(chain_no,dataset,cursor_block) VALUES(7,'audit_held',$1)")
            .bind(height as i64).execute(&mut *trial).await.unwrap();
        let mut page = vec![log.clone()];
        for i in 1..total {
            let mut item = log.clone();
            item["logIndex"] = json!(format!("{:#x}", i + 4));
            page.push(item);
        }
        if total == 104 {
            page.last_mut().unwrap()["address"] = json!(hex::encode_prefixed([77u8; 20]));
        } else {
            page.last_mut().unwrap()["transactionHash"] = json!(hex::encode_prefixed([42u8; 32]));
        }
        let node = |n: usize, pending| {
            Source::new(
                vec![Fake {
                    log: page[n - 1].clone(),
                    tip,
                    answers: true,
                    offline: false,
                    page: Some(page[..n].to_vec()),
                    pending,
                }],
                [hex::decode_to_array(log["topics"][0].as_str().unwrap()).unwrap()].into(),
                1,
                1.try_into().unwrap(),
            )
            .unwrap()
        };
        let mut live = node(warm, false);
        let mut r = Runner::start(&mut trial, &mut live, &service.lease, &settings, || 0)
            .await
            .unwrap()
            .unwrap();
        let enqueue = |r: &mut Runner| {
            r.queue = Queue::new(settings.capacity);
            r.queue.push(Range {
                from: height,
                to: height,
                mode: "range".into(),
            });
        };
        enqueue(&mut r);
        r.audit_step(&mut trial, &mut live, &mut node(warm, false), &policy, || 1)
            .await
            .unwrap();
        assert_eq!(count().fetch_one(&mut *trial).await.unwrap(), warm as i64);
        enqueue(&mut r);
        let mut live = node(total, false);
        let audit = r
            .audit_step(
                &mut trial,
                &mut live,
                &mut node(total, total == 32),
                &policy,
                || 2,
            )
            .await
            .unwrap();
        let marker = || {
            sqlx::query_scalar::<_, i64>(
                "SELECT cursor_block FROM network.checkpoints WHERE chain_no=7 AND dataset='audit_held' AND scope=''",
            )
        };
        let held = marker().fetch_one(&mut *trial).await.unwrap();
        let stored = count().fetch_one(&mut *trial).await.unwrap();
        if total == 104 {
            assert!(matches!(
                audit,
                AuditResult::Compared {
                    repaired: 3,
                    unsettled: 0,
                    ..
                }
            ));
            assert_eq!((held, stored), (-1, 104));
            let paired: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM market.swaps s JOIN market.pools p USING(chain_no,pool_id)
                 WHERE s.block_number=$1 AND p.pool_ref=$2",
            )
            .bind(height as i64)
            .bind([77u8; 20].as_slice())
            .fetch_one(&mut *trial)
            .await
            .unwrap();
            assert_eq!(paired, 1);
            let mut singleton = raws[1]["log"].clone();
            for field in [
                "blockNumber",
                "blockHash",
                "transactionIndex",
                "blockTimestamp",
            ] {
                singleton[field] = log[field].clone();
            }
            singleton["logIndex"] = json!("0x100");
            singleton["topics"][1] = json!(hex::encode_prefixed([91u8; 32]));
            let mut mixed = page.clone();
            mixed.push(singleton);
            let mut peer = Source::new(
                vec![Fake {
                    log: log.clone(),
                    tip,
                    answers: true,
                    offline: false,
                    page: Some(mixed),
                    pending: true,
                }],
                invictus_indexer::evm::plan("eip155:4663").unwrap().audit,
                1,
                1.try_into().unwrap(),
            )
            .unwrap();
            enqueue(&mut r);
            let result = r
                .audit_step(&mut trial, &mut live, &mut peer, &policy, || 3)
                .await
                .unwrap();
            assert!(
                matches!(
                    result,
                    AuditResult::Compared {
                        excluded: 1,
                        unsettled: 0,
                        repaired: 0,
                        ..
                    }
                ),
                "{result:?}"
            );
            let exclusions:i64=sqlx::query_scalar("SELECT count(*) FROM network.quarantine WHERE chain_no=7 AND reason='audit-unregistered-singleton' AND raw->>'pool'=$1")
                .bind(hex::encode([91u8;32])).fetch_one(&mut *trial).await.unwrap();
            assert_eq!(exclusions, 1);
        } else {
            assert!(matches!(
                audit,
                AuditResult::Compared {
                    repaired: 0,
                    unsettled: 1,
                    ..
                }
            ));
            assert_eq!((held, stored), (height as i64, 31));
            assert!(matches!(
                r.audit_step(
                    &mut trial,
                    &mut live,
                    &mut node(total, false),
                    &policy,
                    || 3
                )
                .await
                .unwrap(),
                AuditResult::Idle
            ));
            r.queue.push(Range {
                from: height + 1,
                to: height + 1,
                mode: "range".into(),
            });
            assert!(matches!(
                r.audit_step(&mut trial,&mut live,&mut source(false,false),&policy,||3).await.unwrap(),
                AuditResult::Compared {range,unsettled:0,..} if range.from==height+1
            ));
            assert_eq!(
                marker().fetch_one(&mut *trial).await.unwrap(),
                height as i64
            );
            service.lease.release(&mut trial).await.unwrap();
            let mut r = Runner::start(&mut trial, &mut live, &service.lease, &settings, || 4)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(r.queue.oldest(), Some(height));
            enqueue(&mut r);
            assert!(matches!(
                r.audit_step(&mut trial, &mut live, &mut node(warm, false), &policy, || 5)
                    .await
                    .unwrap(),
                AuditResult::Retry(_)
            ));
            assert_eq!(
                marker().fetch_one(&mut *trial).await.unwrap(),
                height as i64
            );
            let mut branch = trial.begin().await.unwrap();
            service.lease.release(&mut branch).await.unwrap();
            let mut switched =
                Runner::start(&mut branch, &mut live, &service.lease, &settings, || 6)
                    .await
                    .unwrap()
                    .unwrap();
            enqueue(&mut switched);
            let peer = |tip| {
                Source::new(
                    vec![Fake {
                        log: log.clone(),
                        tip,
                        answers: false,
                        offline: false,
                        page: Some(page[..warm].to_vec()),
                        pending: false,
                    }],
                    invictus_indexer::evm::plan("eip155:4663").unwrap().audit,
                    1,
                    1.try_into().unwrap(),
                )
                .unwrap()
            };
            let wrong = Block {
                hash: [33u8; 32],
                ..tip
            };
            assert!(matches!(
                switched
                    .audit_step(&mut branch, &mut live, &mut peer(wrong), &policy, || 7)
                    .await
                    .unwrap(),
                AuditResult::Retry(_)
            ));
            assert_eq!(
                marker().fetch_one(&mut *branch).await.unwrap(),
                height as i64
            );
            assert!(matches!(
                switched
                    .audit_step(&mut branch, &mut live, &mut peer(tip), &policy, || 12)
                    .await
                    .unwrap(),
                AuditResult::Compared { unsettled: 0, .. }
            ));
            assert_eq!(marker().fetch_one(&mut *branch).await.unwrap(), -1);
            assert_eq!(count().fetch_one(&mut *branch).await.unwrap(), 31);
            branch.rollback().await.unwrap();
            r.audit_step(
                &mut trial,
                &mut live,
                &mut node(total, false),
                &policy,
                || 10,
            )
            .await
            .unwrap();
            assert_eq!(count().fetch_one(&mut *trial).await.unwrap(), 32);
            assert_eq!(marker().fetch_one(&mut *trial).await.unwrap(), -1);
        }
        let items: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM network.checkpoints WHERE chain_no=7 AND dataset='audit_item'",
        )
        .fetch_one(&mut *trial)
        .await
        .unwrap();
        assert_eq!(items, 0);
        trial.rollback().await.unwrap();
    }
}
