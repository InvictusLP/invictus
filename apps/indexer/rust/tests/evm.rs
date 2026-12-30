use alloy_primitives::hex;
use invictus_indexer::{evm::*, fork::Block};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    thread,
    time::Duration,
};

struct Local(SocketAddr);
impl Endpoint for Local {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value, Failure> {
        let mut stream = TcpStream::connect(self.0).map_err(|_| Failure::Unavailable)?;
        stream
            .set_read_timeout(Some(Duration::from_millis(300)))
            .unwrap();
        writeln!(stream, "{}", json!([method, params])).map_err(|_| Failure::Unavailable)?;
        serde_json::from_reader(stream).map_err(|_| Failure::Unavailable)
    }
}
fn server(
    answer: impl FnOnce(Value) -> Option<Value> + Send + 'static,
) -> (Local, thread::JoinHandle<()>) {
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = socket.local_addr().unwrap();
    let task = thread::spawn(move || {
        let (mut client, _) = socket.accept().unwrap();
        let mut line = String::new();
        BufReader::new(&client).read_line(&mut line).unwrap();
        if let Some(response) = answer(serde_json::from_str(&line).unwrap()) {
            writeln!(client, "{response}").unwrap();
        }
    });
    (Local(addr), task)
}
fn hash(n: u8) -> String {
    hex::encode_prefixed([n; 32])
}
fn head(n: u8, hit: bool) -> Value {
    json!({"number":format!("{n:#x}"),"hash":hash(n),"parentHash":hash(n-1),"timestamp":"0x2","logsBloom":hex::encode_prefixed([if hit{255u8}else{0};256])})
}
fn log(n: u8) -> Value {
    json!({"blockNumber":format!("{n:#x}"),"blockHash":hash(n),"address":hex::encode_prefixed([1u8;20]),"transactionHash":hash(3),"transactionIndex":"0x0","topics":[hash(9)],"data":"0x","logIndex":"0x1"})
}
fn cp() -> Block {
    Block {
        height: 0,
        hash: [0; 32],
    }
}

#[test]
fn range_reads_check_cursor_tip_and_suspicious_empty_answers() {
    let cursor = Block {
        height: 1,
        hash: [1; 32],
    };
    let mut s = scripted(vec![
        Ok(head(3, false)),
        Ok(head(1, false)),
        Ok(json!([])),
        Ok(head(2, true)),
        Ok(json!([log(2)])),
    ])
    .sparse();
    let Read::Ready { tip, logs } = s.read(cursor, 0, 1).unwrap() else {
        panic!()
    };
    assert_eq!(tip.height, 3);
    assert_eq!(logs.iter().map(|l| l.at.height).collect::<Vec<_>>(), [2]);
    let mut s = scripted(vec![Ok(head(2, false))]).sparse();
    assert!(matches!(s.read(tip, 0, 1), Ok(Read::Idle)));
    let mut fake = log(2);
    fake["blockHash"] = json!(hash(99));
    fake["blockTimestamp"] = json!("0x2");
    let mut s = scripted(vec![
        Ok(head(3, true)),
        Ok(head(1, false)),
        Ok(json!([fake])),
    ])
    .sparse();
    assert_eq!(s.read(cursor, 0, 1).unwrap_err(), Failure::Invalid);
}

#[test]
fn a_single_inflated_head_cannot_pin_the_next_range() {
    let cursor = Block {
        height: 1,
        hash: [1; 32],
    };
    let mut s = scripted(vec![
        Ok(head(240, false)),
        Ok(head(2, true)),
        Ok(head(2, true)),
        Ok(head(1, false)),
        Ok(json!([log(2)])),
    ])
    .sparse();
    assert!(matches!(s.read(cursor, 240, 1), Ok(Read::Idle)));
    assert!(matches!(s.read(cursor, 0, 1), Ok(Read::Idle)));
    assert!(matches!(s.read(cursor, 0, 1), Ok(Read::Ready { logs, .. }) if logs.len() == 1));
}

#[test]
fn sparse_refuses_a_mixed_fork_and_splits_a_capped_answer() {
    let cursor = Block {
        height: 1,
        hash: [1; 32],
    };
    let mut wrong = head(1, false);
    wrong["hash"] = json!(hash(42));
    let mut s = scripted(vec![Ok(head(2, false)), Ok(wrong.clone()), Ok(wrong)]);
    s = s.sparse();
    assert_eq!(s.read(cursor, 0, 1).unwrap_err(), Failure::Invalid);
    let mut s = scripted(vec![
        Ok(head(3, true)),
        Ok(head(1, false)),
        Ok(Value::Array(vec![Value::Null; 10_000])),
        Ok(json!([log(2)])),
        Ok(json!([log(3)])),
        Ok(head(2, true)),
    ])
    .sparse();
    assert!(matches!(s.read(cursor,0,1),Ok(Read::Ready{logs,..}) if logs.len()==2));
}
#[test]
fn a_capped_suffix_allows_only_the_verified_prefix_to_commit() {
    let mut s = scripted(vec![
        Ok(head(3, true)),
        Ok(head(1, false)),
        Err(Failure::TooLarge),
        Ok(json!([log(2)])),
        Err(Failure::TooLarge),
        Ok(head(2, true)),
        Ok(json!([log(2)])),
        Ok(head(3, true)),
        Ok(head(2, true)),
        Err(Failure::TooLarge),
    ])
    .sparse();
    let cursor = Block {
        height: 1,
        hash: [1; 32],
    };
    let Read::Ready { tip, logs } = s.read(cursor, 0, 1).unwrap() else {
        panic!()
    };
    assert_eq!(tip.height, 2);
    assert_eq!(logs.len(), 1);
    assert_eq!(s.read(tip, 0, 1).unwrap_err(), Failure::TooLarge);
}
#[test]
fn sparse_tick_reads_no_intermediate_headers_for_timestamped_logs() {
    let mut event = log(4);
    event["blockTimestamp"] = json!("0x2");
    let mut s = Source::new(
        vec![Script(
            [Ok(head(12, false)), Ok(head(1, false)), Ok(json!([event]))].into(),
        )],
        [[9; 32]].into(),
        20,
        20.try_into().unwrap(),
    )
    .unwrap()
    .sparse();
    assert!(
        matches!(s.read(Block{height:1,hash:[1;32]},0,1),Ok(Read::Ready{logs,..}) if logs.len()==1 && logs[0].at.time_ms==2000)
    );
}
#[test]
fn closed_delayed_and_malformed_head_fail_over() {
    let (a, x) = server(|_| None);
    let (b, y) = server(|_| {
        thread::sleep(Duration::from_millis(500));
        None
    });
    let (c, z) = server(|_| {
        let mut h = head(1, true);
        h["number"] = json!("0x01");
        Some(h)
    });
    let (d, w) = server(|req| {
        assert_eq!(req, json!(["eth_getBlockByNumber", ["latest", false]]));
        Some(head(1, false))
    });
    let mut s = Source::new(vec![a, b, c, d], [[9; 32]].into(), 4, 4.try_into().unwrap()).unwrap();
    assert!(matches!(s.read(cp(),0,1),Ok(Read::Ready{logs,..}) if logs.is_empty()));
    for handle in [x, y, z, w] {
        handle.join().unwrap();
    }
}
struct Script(std::collections::VecDeque<Result<Value, Failure>>);
impl Endpoint for Script {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value, Failure> {
        if method == "eth_getLogs" {
            let q = &params[0];
            assert!(q.get("address").is_none());
            assert_eq!(q["topics"], json!([[hash(9)]]));
            if self.0.len() == 1 && q.get("blockHash").is_some() {
                assert_eq!(q["blockHash"], hash(2));
            }
        }
        self.0.pop_front().unwrap()
    }
}
fn scripted(values: Vec<Result<Value, Failure>>) -> Source<Script> {
    Source::new(
        vec![Script(values.into())],
        [[9; 32]].into(),
        2,
        2.try_into().unwrap(),
    )
    .unwrap()
}
#[test]
fn rereads_missing_tail_by_hash() {
    let mut s = scripted(vec![
        Ok(head(2, true)),
        Ok(head(1, true)),
        Ok(json!([log(1)])),
        Ok(json!([log(2)])),
    ]);
    let Read::Ready { tip, logs } = s.read(cp(), 0, 1).unwrap() else {
        panic!()
    };
    assert_eq!(tip.height, 2);
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[1].at.height, 2);
}
#[test]
fn split_and_validate() {
    let mut s = scripted(vec![
        Ok(head(2, true)),
        Ok(head(1, true)),
        Err(Failure::TooLarge),
        Ok(json!([log(1)])),
        Ok(json!([log(2)])),
    ]);
    assert!(matches!(s.read(cp(),0,1),Ok(Read::Ready{logs,..}) if logs.len()==2));
    for (field, value) in [
        ("blockHash", json!(hash(3))),
        ("removed", json!(true)),
        ("topics", json!([hash(4)])),
        ("blockNumber", json!("0x2")),
        ("logIndex", json!("0x00")),
    ] {
        let mut fake = log(1);
        fake[field] = value;
        let mut s = scripted(vec![Ok(head(1, true)), Ok(json!([fake]))]);
        assert_eq!(s.read(cp(), 0, 1).unwrap_err(), Failure::Invalid);
    }
    let mut liar = scripted(vec![Ok(head(3, true)), Ok(head(2, true))]);
    assert_eq!(liar.read(cp(), 0, 1).unwrap_err(), Failure::Invalid);
}

#[test]
fn loopback_omits_a_tail_then_invents_a_log() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        for i in 0..5 {
            let (mut socket, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&socket).read_line(&mut line).unwrap();
            let req: Value = serde_json::from_str(&line).unwrap();
            let result = match i {
                0 | 3 => {
                    assert_eq!(req[0], "eth_getBlockByNumber");
                    head(if i == 0 { 1 } else { 2 }, true)
                }
                1 => {
                    assert_eq!(req[0], "eth_getLogs");
                    assert_eq!(
                        req[1][0],
                        json!({"fromBlock":"0x1","toBlock":"0x1","topics":[[hash(9)]]})
                    );
                    json!([])
                }
                2 => {
                    assert_eq!(req[1][0]["blockHash"], hash(1));
                    json!([log(1)])
                }
                _ => {
                    let mut invented = log(2);
                    invented["blockHash"] = json!(hash(199));
                    json!([invented])
                }
            };
            writeln!(socket, "{result}").unwrap();
        }
    });
    let mut reader = Source::new(
        vec![Local(addr)],
        [[9; 32]].into(),
        1,
        1.try_into().unwrap(),
    )
    .unwrap();
    let Read::Ready { tip, logs } = reader.read(cp(), 0, 1).unwrap() else {
        panic!()
    };
    assert_eq!(logs.len(), 1);
    assert_eq!(reader.read(tip, 0, 1).unwrap_err(), Failure::Invalid);
    server.join().unwrap();
}
