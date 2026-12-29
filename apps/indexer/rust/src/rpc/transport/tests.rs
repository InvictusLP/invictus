use super::*;
use crate::evm::{Read, Source};
use crate::fork::Block;
use alloy_primitives::hex;
use std::sync::atomic::AtomicUsize;

#[tokio::test]
async fn alloy_matches_out_of_order_ids_and_retries_only_a_rate_limit() {
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let wire = service_fn(move |packet: RequestPacket| -> TransportFut<'static> {
        let attempt = count.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            assert_eq!(packet.len(), 3);
            if attempt == 0 {
                return Err(Kind::http_error(429, String::new()));
            }
            let mut replies = packet
                .requests()
                .iter()
                .enumerate()
                .rev()
                .map(|(i, r)| json!({"jsonrpc":"2.0","id":r.id(),"result":i}))
                .collect::<Vec<_>>();
            let result = checked(&packet, &serde_json::to_vec(&replies).unwrap());
            replies[1] = replies[0].clone();
            assert!(checked(&packet, &serde_json::to_vec(&replies).unwrap()).is_err());
            result
        })
    });
    let client = RpcClient::new(RetryBackoffLayer::new(1, 1, 60).layer(wire), false);
    let answers = requests(client, "eth_call".into(), vec![json!([]); 3])
        .await
        .unwrap();
    assert_eq!(
        answers
            .into_iter()
            .collect::<TransportResult<Vec<Value>>>()
            .unwrap(),
        [json!(0), json!(1), json!(2)]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}
#[tokio::test]
async fn recorded_robinhood_swaps_survive_empty_ranges_then_lagging_nodes() {
    let samples: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../../../packages/db/tests/fixtures/robinhood-swaps.json"
    ))
    .unwrap();
    assert_eq!(samples.len(), 4);
    for sample in samples {
        recover_swap(sample["log"].clone()).await;
    }
}

async fn recover_swap(mut event: Value) {
    let height = event["blockNumber"].as_u64().unwrap();
    let hash = hex::decode_to_array::<_, 32>(event["blockHash"].as_str().unwrap()).unwrap();
    let tx = hex::decode_to_array::<_, 32>(event["transactionHash"].as_str().unwrap()).unwrap();
    let time = event["blockTimestamp"].as_u64().unwrap();
    for field in [
        "blockNumber",
        "blockTimestamp",
        "logIndex",
        "transactionIndex",
    ] {
        event[field] = json!(format!("{:#x}", event[field].as_u64().unwrap()));
    }
    let topic = hex::decode_to_array::<_, 32>(event["topics"][0].as_str().unwrap()).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let wire = service_fn(move |packet: RequestPacket| -> TransportFut<'static> {
        let call = count.fetch_add(1, Ordering::SeqCst);
        let event = event.clone();
        Box::pin(async move {
            let request = serde_json::to_value(&packet).unwrap();
            // Headers are simulated. The swap, its block hash and time are recorded.
            let block = |n: u64, id: [u8; 32], parent: [u8; 32]| {
                json!({
                    "number":format!("{n:#x}"), "hash":hex::encode_prefixed(id),
                    "parentHash":hex::encode_prefixed(parent),
                    "timestamp":event["blockTimestamp"],"logsBloom":hex::encode_prefixed([255u8;256])
                })
            };
            let result = match call {
                0 => block(height, hash, [1; 32]),
                1 | 4 => block(height - 1, [1; 32], [0; 32]),
                2 => {
                    assert_eq!(request["method"], "eth_getLogs");
                    assert!(request["params"][0].get("address").is_none());
                    json!([])
                }
                3 => {
                    assert_eq!(request["params"][0]["blockHash"], event["blockHash"]);
                    json!([event])
                }
                _ => panic!("unexpected extra call"),
            };
            checked(
                &packet,
                &serde_json::to_vec(&json!({"id":request["id"],"jsonrpc":"2.0","result":result}))
                    .unwrap(),
            )
        })
    });
    let runtime = Handle::current();
    let mut op = Operator::new("test".into(), "https://test.invalid".into()).unwrap();
    op.route = Some(Route {
        client: RpcClient::new(wire, false),
        runtime: runtime.clone(),
    });
    let rpc = Rpc::guarded(vec![op], false, 3, 3, runtime, Arc::new(|| 0));
    tokio::task::spawn_blocking(move || {
        let mut source = Source::new(vec![rpc], [topic].into(), 4, 4.try_into().unwrap())
            .unwrap()
            .sparse();
        let Read::Ready { tip, logs } = source
            .read(
                Block {
                    height: height - 1,
                    hash: [1; 32],
                },
                0,
                1,
            )
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(logs.len(), 1);
        assert_eq!(logs[0].topics[0], topic);
        assert_eq!(tip, Block { height, hash });
        assert_eq!(logs[0].at.tx, tx);
        assert_eq!(logs[0].at.time_ms, time * 1000);
        assert!(matches!(source.read(tip, 0, 1), Ok(Read::Idle)));
    })
    .await
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 5);
}
