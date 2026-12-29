use std::{
    io::Write,
    process::{Command, Output, Stdio},
};

use serde_json::{Value, json};

fn packet() -> Value {
    let mut recorded: Value =
        serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    let address = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
    let topic0 = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    let candidates: Vec<_> = recorded["receipts"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|receipt| receipt["logs"].as_array().unwrap())
        .filter(|log| log["address"] == address && log["topics"][0] == topic0)
        .map(|log| {
            let mut candidate = log.as_object().unwrap().clone();
            candidate.remove("blockTimestamp");
            candidate.remove("blockTimestampMs");
            Value::Object(candidate)
        })
        .collect();

    json!({
        "version": 1,
        "from": 64_962_255,
        "to": 64_962_255,
        "parentHash": recorded["anchor"]["parentHash"],
        "address": address,
        "topic0": topic0,
        "blocks": [{
            "anchor": {
                "number": 64_962_255,
                "hash": recorded["anchor"]["hash"],
                "parentHash": recorded["anchor"]["parentHash"],
            },
            "block": recorded["block"].take(),
            "receipts": recorded["receipts"].take(),
        }],
        "candidates": candidates,
    })
}

fn run(input: &str, limit: usize) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_base-shadow-verify"))
        .arg(limit.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn rejects(input: &Value) -> String {
    let input = input.to_string();
    let result = run(&input, input.len());
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
    String::from_utf8(result.stderr).unwrap()
}

#[test]
fn sends_an_ack_only_for_an_exact_interval() {
    let packet = packet();
    let input = packet.to_string();
    let result = run(&input, input.len());
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&result.stdout).unwrap(),
        json!({ "version": 1, "block": 64_962_255,
           "hash": packet["blocks"][0]["anchor"]["hash"], "matched": 20 })
    );

    let mut short = packet.clone();
    short["candidates"].as_array_mut().unwrap().pop();
    assert!(rejects(&short).contains("LogCount"));
    let mut missing_block = packet;
    missing_block["to"] = json!(64_962_256);
    assert!(rejects(&missing_block).contains("BlockCount"));
}

#[test]
fn fails_closed_on_removed_logs_unknown_fields_and_oversize_input() {
    let mut removed = packet();
    removed["candidates"][0]["removed"] = json!(true);
    assert!(rejects(&removed).contains("removed candidate log"));
    let mut unknown = packet();
    unknown["unrecognized"] = json!(1);
    assert!(rejects(&unknown).contains("invalid proof packet"));
    // One byte past the limit is rejected even for syntactically valid JSON.
    let result = run("{}", 1);
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
    assert!(
        String::from_utf8(result.stderr)
            .unwrap()
            .contains("exceeds the byte limit")
    );
}

#[test]
fn quantity_matches_typescript() {
    for line in include_str!("fixtures/quantities.jsonl").lines() {
        let (input, expected): (String, Value) = serde_json::from_str(line).unwrap();
        let actual =
            invictus_chain_proof::packet::quantity(&input).map_or(json!("invalid"), Value::from);
        assert_eq!(actual, expected, "{input}");
    }
}

#[test]
fn rejects_contradictory_metadata_and_unproven_types() {
    for (path, value) in [
        ("/block/hash", json!(format!("0x{}", "00".repeat(32)))),
        ("/receipts/0/transactionIndex", json!("0x1")),
        ("/receipts/0/type", json!("0x7d")),
        ("/block/transactions/1/type", json!("0xff")),
        (
            "/receipts/1/transactionHash",
            json!(format!("0x{}", "00".repeat(32))),
        ),
    ] {
        let mut input = packet();
        *input["blocks"][0].pointer_mut(path).unwrap() = value;
        assert!(rejects(&input).contains("invalid proof packet"));
    }
}
