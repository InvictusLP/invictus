#![cfg(feature = "solana-clmm-rpc")]

use invictus_indexer::solana_clmm_rpc::{
    BlockRefusal, BlockRequest, ReportedBlock, inspect_response,
};
use serde_json::{Value, json};

const REQUEST: BlockRequest = BlockRequest {
    id: 71,
    slot: 466_867_901,
};

fn envelope() -> Value {
    let archive: Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let trace = archive
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["variant"] == "clmm")
        .unwrap();
    let failed_sig = bs58::encode([31; 64]).into_string();
    let hash = bs58::encode([17; 32]).into_string();
    let previous_hash = bs58::encode([23; 32]).into_string();
    let instruction = json!({"programIdIndex":0,"accounts":[],"data":""});
    json!({
        "jsonrpc":"2.0","id":REQUEST.id,
        "result":{
            "blockhash":hash,"previousBlockhash":previous_hash,
            "parentSlot":REQUEST.slot-2,"blockTime":trace["blockTime"],
            "transactions":[
                {"version":"legacy",
                 "transaction":{"signatures":[failed_sig],"message":{"instructions":[instruction]}},
                 "meta":{"err":{"InstructionError":[0,"InvalidArgument"]},"logMessages":null}},
                {"version":0,
                 "transaction":{"signatures":[trace["signature"]],"message":{"instructions":[instruction]}},
                 "meta":{"err":null,"logMessages":trace["logs"]}}
            ]
        }
    })
}

fn inspect(value: Value) -> Result<ReportedBlock, BlockRefusal> {
    inspect_response(REQUEST, &serde_json::to_vec(&value).unwrap())
}

#[test]
fn sends_full_finalized_request_with_explicit_version_ceiling() {
    assert_eq!(
        REQUEST.body(),
        json!({
            "jsonrpc":"2.0","id":71,"method":"getBlock","params":[466867901,{
                "commitment":"finalized","encoding":"json","transactionDetails":"full",
                "maxSupportedTransactionVersion":0,"rewards":false
            }]
        })
    );
}

#[test]
fn uses_archive_values_and_keeps_failed_predecessor_in_block_order() {
    let observed = inspect(envelope()).unwrap();
    assert_eq!(observed.slot, REQUEST.slot);
    assert_eq!(observed.parent_slot, REQUEST.slot - 2);
    assert_eq!(observed.block_hash, [17; 32]);
    assert_eq!(observed.previous_block_hash, [23; 32]);
    assert_eq!(observed.unix_seconds, 1_794_130_789);
    assert_eq!(observed.transaction_count, 2);
    let [swap] = observed.swaps.as_slice() else {
        panic!("expected one observed swap")
    };
    assert_eq!(swap.position.transaction_index, 1);
    assert_eq!(swap.position.log_index, 44);
    assert_eq!(swap.position.event_ordinal, 45);
    assert_eq!((swap.amount0, swap.amount1), (-215_618_639, 19_250_000));
    assert_eq!(swap.sqrt_price_x96, 23_668_190_001_663_789_614_365_671_424);
}

#[test]
fn refuses_unavailable_or_partial_rpc_results() {
    assert_eq!(
        inspect(json!({"jsonrpc":"2.0","id":71,"result":null})),
        Err(BlockRefusal::BlockUnavailable)
    );
    assert_eq!(
        inspect(json!({"jsonrpc":"2.0","id":71,"error":{"code":-32015}})),
        Err(BlockRefusal::RpcError(-32015))
    );
    assert_eq!(
        inspect(json!({"jsonrpc":"2.0","id":71,"result":null,"error":{"code":-32015}})),
        Err(BlockRefusal::InvalidEnvelope)
    );
    let mut block = envelope();
    block["id"] = json!(72);
    assert_eq!(inspect(block), Err(BlockRefusal::InvalidEnvelope));
    let mut block = envelope();
    let b = block["result"].as_object_mut().unwrap();
    b.remove("transactions");
    b.insert("signatures".into(), json!(["test"]));
    assert_eq!(inspect(block), Err(BlockRefusal::InvalidBlock));
    let malformed = br#"{"jsonrpc":"2.0","id":71,"result":null,"result":null}"#;
    assert_eq!(
        inspect_response(REQUEST, malformed),
        Err(BlockRefusal::InvalidEnvelope)
    );
}

#[test]
fn incomplete_later_transaction_refuses_entire_block() {
    let mut block = envelope();
    let txs = block["result"]["transactions"].as_array_mut().unwrap();
    let mut later = txs[0].clone();
    later["meta"] = Value::Null;
    later["transaction"]["signatures"][0] = json!(bs58::encode([29; 64]).into_string());
    txs.push(later);
    assert_eq!(inspect(block), Err(BlockRefusal::MissingMetadata(2)));
}

#[test]
fn rejects_missing_status_null_logs_and_truncated_logs() {
    let mut block = envelope();
    block["result"]["transactions"][1]["meta"]
        .as_object_mut()
        .unwrap()
        .remove("err");
    assert_eq!(inspect(block), Err(BlockRefusal::InvalidStatus(1)));
    let mut block = envelope();
    block["result"]["transactions"][1]["meta"]["logMessages"] = Value::Null;
    assert_eq!(inspect(block), Err(BlockRefusal::MissingLogs(1)));
    let mut block = envelope();
    block["result"]["transactions"][1]["meta"]["logMessages"]
        .as_array_mut()
        .unwrap()
        .push(json!("Log truncated"));
    assert!(matches!(
        inspect(block),
        Err(BlockRefusal::InvalidTrace(1, _))
    ));
}

#[test]
fn rejects_duplicate_invalid_signatures_versions_and_block_identity() {
    let mut block = envelope();
    let sig = block["result"]["transactions"][0]["transaction"]["signatures"][0].clone();
    block["result"]["transactions"][1]["transaction"]["signatures"][0] = sig;
    assert_eq!(inspect(block), Err(BlockRefusal::DuplicateSignature(1)));
    let mut block = envelope();
    block["result"]["transactions"][1]["transaction"]["signatures"][0] = json!("bad");
    assert_eq!(inspect(block), Err(BlockRefusal::InvalidSignature(1)));
    let mut block = envelope();
    block["result"]["transactions"][1]["version"] = json!(1);
    assert_eq!(inspect(block), Err(BlockRefusal::UnsupportedVersion(1)));
    let mut block = envelope();
    block["result"]["parentSlot"] = json!(REQUEST.slot);
    assert_eq!(inspect(block), Err(BlockRefusal::InvalidBlock));
}
