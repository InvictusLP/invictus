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
async fn recorded_event_survives_an_empty_range_then_a_lagging_node() {
    let line = include_str!("../../../tests/fixtures/events.txt")
        .lines()
        .next()
        .unwrap();
    let sample: Value = serde_json::from_str(line).unwrap();
    let mut event = sample["logs"][0].clone();
    let topic = hex::decode_to_array::<_, 32>(event["topics"][0].as_str().unwrap()).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let hash = |n: u8| hex::encode_prefixed([n; 32]);
    event["blockHash"] = json!(hash(2));
    event["blockNumber"] = json!("0x2");
    event["transactionHash"] = json!(hash(4));
    event["transactionIndex"] = json!("0x0");
    event["logIndex"] = json!("0x1");
    let wire = service_fn(move |packet: RequestPacket| -> TransportFut<'static> {
        let call = count.fetch_add(1, Ordering::SeqCst);
        let event = event.clone();
        Box::pin(async move {
            let request = serde_json::to_value(&packet).unwrap();
            let block = |n: u8| json!({"number":format!("{n:#x}"),"hash":hash(n),"parentHash":hash(n-1),"timestamp":"0x2","logsBloom":hex::encode_prefixed([255u8;256])});
            let result = match call {
                0 => block(2),
                1 | 4 => block(1),
                2 => {
                    assert_eq!(request["method"], "eth_getLogs");
                    assert!(request["params"][0].get("address").is_none());
                    json!([])
                }
                3 => {
                    assert_eq!(request["params"][0]["blockHash"], hash(2));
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
                    height: 1,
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
        assert!(matches!(source.read(tip, 0, 1), Ok(Read::Idle)));
    })
    .await
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 5);
}
