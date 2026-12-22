use invictus_indexer::bsc_infinity_archive::{
    BSC, MissingProvenance, PoolJoin, Refusal, SparseLog, audit,
};
use serde_json::Value;

const ARCHIVE: &str =
    include_str!("../../../../packages/protocols/tests/fixtures/pancake-infinity-cl-logs.json");

fn retained() -> Vec<SparseLog> {
    serde_json::from_str::<Value>(ARCHIVE)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| {
            r["chain"] == "eip155:56" && matches!(r["event"].as_str(), Some("Initialize" | "Swap"))
        })
        .map(|r| {
            let l = &r["log"];
            for absent in [
                "blockHash",
                "blockTimestamp",
                "transactionIndex",
                "receiptsRoot",
            ] {
                assert!(!l.as_object().unwrap().contains_key(absent));
            }
            SparseLog {
                chain: BSC,
                address: l["address"].as_str().unwrap().parse().unwrap(),
                topics: l["topics"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| t.as_str().unwrap().parse().unwrap())
                    .collect(),
                data: l["data"].as_str().unwrap().parse().unwrap(),
                height: l["blockNumber"].as_u64().unwrap(),
                transaction: l["transactionHash"].as_str().unwrap().parse().unwrap(),
                log_index: u32::try_from(l["logIndex"].as_u64().unwrap()).unwrap(),
            }
        })
        .collect()
}

#[test]
fn real_bsc_swaps_decode_but_no_earlier_initialize_matches() {
    let logs = retained();
    assert_eq!(logs.len(), 4);
    let swaps = audit(&logs).unwrap();
    assert_eq!(swaps.len(), 2, "nonempty evidence required");
    let a = &swaps[0];
    let b = &swaps[1];
    assert_eq!(
        (a.height, b.height, a.log_index, b.log_index),
        (132168442, 132168442, 12, 103)
    );
    assert_ne!(a.pool, b.pool);
    assert_eq!(
        a.pool.to_string(),
        "0x0ed93383c381227876010a8b163e54baba7d5726636b04dd9201806f299f0862"
    );
    assert_eq!(
        b.pool.to_string(),
        "0xba2eab70102e8e1ca982dce825328cadf1cd33ca4e0d1bb4e7408fe9bcdecec4"
    );
    assert_eq!(
        (a.pool_delta0.to_string(), a.pool_delta1.to_string()),
        (
            "-442875225402800963557".into(),
            "58242275393230404872".into()
        )
    );
    assert_eq!(
        (b.pool_delta0.to_string(), b.pool_delta1.to_string()),
        (
            "-51344658150517287216".into(),
            "3000000000000000000000".into()
        )
    );
    assert_eq!(
        (
            a.tick,
            b.tick,
            a.fee_ppb,
            b.fee_ppb,
            a.protocol_fee_raw,
            b.protocol_fee_raw
        ),
        (-20286, 40680, 99000, 99000, 32, 32)
    );
    assert_eq!(
        a.sqrt_price_x96.to_string(),
        "28734805561146851357956434097"
    );
    assert_eq!(
        b.sqrt_price_x96.to_string(),
        "605621832139690115699422112355"
    );
    for swap in &swaps {
        assert_eq!(swap.pool_join, PoolJoin::MissingEarlierInitialize);
        use MissingProvenance::*;
        assert_eq!(
            swap.missing_provenance(),
            [
                BlockHash,
                BlockTimestamp,
                TransactionIndex,
                ReceiptCommitment
            ]
        );
    }
}

#[test]
fn cross_chain_manager_duplicates_and_bad_signed_padding_are_refused() {
    let source = retained();
    for chain in [8453, 5042] {
        let mut other = source.clone();
        other[2].chain = chain;
        assert_eq!(audit(&other), Err(Refusal::WrongLane));
    }
    let mut dupe = source.clone();
    dupe.push(source[2].clone());
    assert_eq!(audit(&dupe), Err(Refusal::DuplicatePosition));
    let mut noncanonical = source.clone();
    let mut word = noncanonical[2].data.to_vec();
    word[128] = 0;
    noncanonical[2].data = word.into();
    assert_eq!(audit(&noncanonical), Err(Refusal::InvalidLog));
}

#[test]
fn synthetic_exact_pool_join_does_not_supply_missing_provenance() {
    let source = retained();
    let swap = &source[2];
    let mut init = source[0].clone();
    init.topics[1] = swap.topics[1];
    let joined = audit(&[swap.clone(), init.clone()]).unwrap();
    assert_eq!(
        joined[0].pool_join,
        PoolJoin::ArchiveMatchedHooklessInitialize
    );
    assert_eq!(joined[0].missing_provenance().len(), 4);
    let mut hooked = source[1].clone();
    hooked.topics[1] = swap.topics[1];
    let unreviewed = audit(&[swap.clone(), hooked]).unwrap();
    assert!(matches!(
        unreviewed[0].pool_join,
        PoolJoin::HooksUnreviewed(_)
    ));
    init.height = swap.height + 1;
    assert_eq!(
        audit(&[init, swap.clone()]).unwrap()[0].pool_join,
        PoolJoin::MissingEarlierInitialize
    );
}
