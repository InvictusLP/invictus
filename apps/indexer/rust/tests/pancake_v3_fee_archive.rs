use alloy_primitives::{Address, B256, Bytes};
use invictus_indexer::pancake_v3_fee_archive::{Refusal, decode};
use serde::Deserialize;

#[derive(Deserialize)]
struct Archive {
    source_git_blob: String,
    swaps: Vec<Archived>,
}
#[derive(Deserialize)]
struct Archived {
    chain: String,
    log: Log,
    args: Args,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Log {
    address: String,
    topics: Vec<String>,
    data: String,
    block_number: u64,
    transaction_hash: String,
    log_index: u32,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Args {
    protocol_fees_token0: String,
    protocol_fees_token1: String,
}
fn archive() -> Archive {
    serde_json::from_str(include_str!("fixtures/pancake-v3-fee-archive.json")).unwrap()
}
fn parts(row: &Archived) -> (Address, Vec<B256>, Bytes) {
    (
        row.log.address.parse().unwrap(),
        row.log.topics.iter().map(|t| t.parse().unwrap()).collect(),
        row.log.data.parse().unwrap(),
    )
}
#[test]
fn archived_swaps_preserve_both_fee_words_but_not_lp_earnings() {
    let archive = archive();
    assert_eq!(
        archive.source_git_blob,
        "3e4957168e87b684ed435b841d09b73faad53cc1"
    );
    assert_eq!(archive.swaps.len(), 3);
    for (row, (chain, height, token0, token1)) in archive.swaps.iter().zip([
        ("eip155:1", 26359403, 5733, 0),
        ("eip155:56", 132110062, 10335271796292341880, 0),
        ("eip155:8453", 54117066, 0, 110775880264),
    ]) {
        let (pool, topics, data) = parts(row);
        assert_eq!(row.chain, chain);
        assert_eq!(row.log.block_number, height);
        assert_ne!(
            row.log.transaction_hash.parse::<B256>().unwrap(),
            B256::ZERO
        );
        assert!(row.log.log_index > 0);
        let evidence = decode(pool, &topics, &data).unwrap();
        assert_eq!(evidence.pool(), pool);
        assert_eq!(evidence.token0_raw(), token0);
        assert_eq!(evidence.token1_raw(), token1);
        assert_eq!(
            evidence.token0_raw().to_string(),
            row.args.protocol_fees_token0
        );
        assert_eq!(
            evidence.token1_raw().to_string(),
            row.args.protocol_fees_token1
        );
    }
}

#[test]
fn bsc_measured_zero_is_distinct_from_missing_or_malformed_words() {
    let archive = archive();
    let (pool, topics, data) = parts(&archive.swaps[1]);
    let original = decode(pool, &topics, &data).unwrap();
    // Test-only ABI mutation; this is not an alternate authentic chain log.
    let mut zero = data.to_vec();
    let end = zero.len();
    zero[end - 64..].fill(0);
    let measured_zero = decode(pool, &topics, &zero).unwrap();
    assert_eq!(
        (measured_zero.token0_raw(), measured_zero.token1_raw()),
        (0, 0)
    );
    assert_ne!(measured_zero, original);
    assert_eq!(
        decode(pool, &topics, &zero[..end - 32]),
        Err(Refusal::InvalidSwap)
    );
    zero[end - 64] = 1; // not valid uint128 padding
    assert_eq!(decode(pool, &topics, &zero), Err(Refusal::InvalidSwap));
    let mut wrong = topics.clone();
    wrong[0] = B256::ZERO;
    assert_eq!(decode(pool, &wrong, &data), Err(Refusal::InvalidSwap));
    wrong = topics;
    wrong[1].0[0] = 1;
    assert_eq!(decode(pool, &wrong, &data), Err(Refusal::InvalidSwap));
}
