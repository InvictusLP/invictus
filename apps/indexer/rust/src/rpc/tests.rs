use super::*;
use crate::solana::{Finalized, apply::Reads};
use std::sync::atomic::{AtomicU64, Ordering};

fn route(answer: impl Fn(bool, Value) -> (u16, Value) + Send + 'static) -> Rpc {
    let operators = ["first", "second"]
        .map(|name| Operator::new(name.into(), format!("https://{name}.invalid")).unwrap())
        .into();
    let send = Box::new(move |r: Request| {
        assert_eq!((r.max_bytes, r.max_redirects), (64 << 20, 0));
        let input = serde_json::from_str(&r.body.unwrap()).unwrap();
        let (status, result) = answer(r.url.contains("first"), input);
        let (tx, rx) = mpsc::channel();
        tx.send(Ok(Arc::new(Response {
            status,
            last_modified: None,
            retry_after_s: Some(600),
            body: serde_json::to_vec(&result).unwrap(),
        })))
        .unwrap();
        rx
    });
    Rpc {
        operators,
        send,
        width: 4,
        secondary_width: 2,
        now: Arc::new(|| 1),
    }
}
#[test]
fn rate_cap_and_class_isolation() {
    let mut rpc = route(|first, req| {
        if first && req["method"] == "eth_getLogs" {
            (429, Value::Null)
        } else {
            (200, json!({"result":first}))
        }
    });
    let clock = Arc::new(AtomicU64::new(1));
    let now = clock.clone();
    rpc.now = Arc::new(move || now.load(Ordering::Relaxed));
    assert_eq!(rpc.call("eth_getLogs", &json!([])), Ok(json!(false)));
    assert_eq!(rpc.operators[0].classes[2].until, 300001);
    assert_eq!(rpc.call("eth_call", &json!([])), Ok(json!(true)));
    clock.store(300001, Ordering::Relaxed);
    assert_eq!(rpc.call("eth_getLogs", &json!([])), Ok(json!(false)));
    assert_eq!(rpc.operators[0].classes[2].until, 600001);
}
#[test]
fn request_never_retries_and_fatal_disables_all() {
    let mut rpc = route(|first, req| {
        if !first {
            return (200, json!({"result":true}));
        }
        let message = if req["method"] == "eth_call" {
            "revert: quota"
        } else {
            "quota"
        };
        (200, json!({"error":{"code":-32000,"message":message}}))
    });
    assert_eq!(rpc.call("eth_call", &json!([])), Err(Failure::TooLarge));
    assert_eq!(rpc.call("eth_getLogs", &json!([])), Ok(json!(true)));
    assert_eq!(rpc.call("eth_call", &json!([])), Ok(json!(true)));
}
#[test]
fn stale_accounts_open_circuit_and_only_explicit_skip_is_null() {
    let mut rpc = route(|first, req| match req["method"].as_str().unwrap() {
        "getMultipleAccounts" => {
            assert_eq!(req["params"][1]["minContextSlot"], 5);
            (
                200,
                json!({"result":{"context":{"slot":if first{4}else{5}},"value":[null]}}),
            )
        }
        _ => (
            200,
            json!({"error":{"code":-32007,"message":"Slot 7 was skipped!"}}),
        ),
    });
    for _ in 0..5 {
        let a = rpc.confirmed(&["1".repeat(32)], Some(5)).unwrap();
        assert_eq!(a.slot, 5);
    }
    assert_eq!(rpc.operators[0].classes[1].faults, 4);
    assert_eq!(rpc.block(7), Ok(None));
    assert!(rpc.block(8).is_err());
}
#[test]
fn only_bad_batch_members_are_replayed() {
    let mut rpc = route(|first, req| {
        let n = &req["params"][0];
        if !first {
            assert_eq!(n, 2)
        }
        let result = if first && n == 2 {
            Value::Null
        } else {
            n.clone()
        };
        (200, json!({"result":result}))
    });
    let answers = rpc.batch(
        "getTransaction",
        &[json!([1]), json!([2]), json!([3])],
        |_, v| v.as_u64().ok_or(Failure::Invalid),
    );
    assert_eq!(answers, Ok(vec![1, 2, 3]));
}
