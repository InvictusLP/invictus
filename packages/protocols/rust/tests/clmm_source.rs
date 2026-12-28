use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::clmm_source::{SourceRefusal, observed_deltas};
use serde_json::Value;

#[test]
fn preserves_full_trace_order_and_exact_q96() {
    let archive: Value = serde_json::from_str(include_str!(
        "../../../../apps/indexer/tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let row = archive
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["variant"] == "clmm")
        .unwrap();
    let signature = row["signature"].as_str().unwrap();
    let mut logs: Vec<String> = serde_json::from_value(row["logs"].clone()).unwrap();
    let mut payload = STANDARD
        .decode(logs[44].strip_prefix("Program data: ").unwrap())
        .unwrap();
    payload[8..40].fill(41);
    payload[136..144].copy_from_slice(&77u64.to_le_bytes());
    logs.insert(45, format!("Program data: {}", STANDARD.encode(&payload)));
    let found = observed_deltas(signature, 1, &logs, false).unwrap();
    let [first, second] = found.as_slice() else {
        panic!("expected two events")
    };
    assert_eq!(
        (first.amount0, first.amount1, first.sqrt_price_x96),
        (-215618639, 19250000, 23668190001663789614365671424)
    );
    assert_eq!(
        (
            first.position.transaction_index,
            first.position.log_index,
            first.position.event_ordinal
        ),
        (1, 44, 45)
    );
    assert_eq!(
        (
            second.position.transaction_index,
            second.position.log_index,
            second.position.event_ordinal
        ),
        (1, 45, 46)
    );
    assert_eq!((second.pool, second.amount0), ([41; 32], -77));
    assert_ne!(first.pool, second.pool);
    assert_eq!(first.position.signature, second.position.signature);
    payload[144..152].copy_from_slice(&1u64.to_le_bytes());
    logs[45] = format!("Program data: {}", STANDARD.encode(payload));
    assert_eq!(
        observed_deltas(signature, 1, &logs, false),
        Err(SourceRefusal::UnsupportedTransferFee)
    );
    assert_eq!(
        observed_deltas("bad", 1, &logs, false),
        Err(SourceRefusal::InvalidSignature)
    );
}
