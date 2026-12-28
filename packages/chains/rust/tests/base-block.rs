use alloy_consensus::{
    Header,
    proofs::{calculate_receipt_root, calculate_transaction_root},
};
use alloy_primitives::{Address, B256, Bytes, Log, address, b256};
use invictus_chain_proof::{
    BaseInterval, BlockInput, BlockLog, IntervalError, ProofError, verify_base_block,
    verify_base_interval,
};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};
use serde_json::Value;

fn hash(value: &Value) -> B256 {
    value.as_str().unwrap().parse().unwrap()
}

// PublicNode finalized block body and receipts, corroborated by a Pocket header at the same height.
fn fixture() -> Value {
    serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap()
}

fn block(fixture: &Value) -> (B256, Header, Vec<OpTxEnvelope>, Vec<OpReceiptEnvelope>) {
    let anchor = hash(&fixture["anchor"]["hash"]);
    let header = serde_json::from_value(fixture["block"].clone()).unwrap();
    let transactions = serde_json::from_value(fixture["block"]["transactions"].clone()).unwrap();
    let receipts = serde_json::from_value(fixture["receipts"].clone()).unwrap();
    (anchor, header, transactions, receipts)
}

#[test]
fn verifies_recorded_base_logs_in_consensus_order() {
    let fixture = fixture();
    let (anchor, header, transactions, receipts) = block(&fixture);
    let other_header: Header = serde_json::from_value(fixture["anchor"].clone()).unwrap();
    assert_eq!(other_header.hash_slow(), anchor);
    assert_eq!(transactions.len(), 35);
    assert_eq!(
        transactions
            .iter()
            .filter(|tx| matches!(tx, OpTxEnvelope::Deposit(_)))
            .count(),
        2
    );
    let logs = verify_base_block(anchor, &header, &transactions, &receipts).unwrap();
    assert_eq!(logs.len(), 102);
    let expected = fixture["receipts"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .flat_map(|(transaction_index, receipt)| {
            receipt["logs"]
                .as_array()
                .unwrap()
                .iter()
                .map(move |log| (transaction_index, log))
        });
    for (expected_index, (log, (tx_index, recorded))) in logs.iter().zip(expected).enumerate() {
        assert_eq!(log.block_number, 64_962_255);
        assert_eq!(log.block_hash, anchor);
        assert_eq!(log.transaction_hash, hash(&recorded["transactionHash"]));
        assert_eq!(log.transaction_index, tx_index);
        assert_eq!(log.log_index, expected_index);
        assert_eq!(recorded["logIndex"], format!("0x{expected_index:x}"));
        assert_eq!(*log.log, serde_json::from_value(recorded.clone()).unwrap());
    }
}

#[test]
fn rejects_an_unanchored_block_and_missing_or_reordered_inputs() {
    let (anchor, header, mut transactions, mut receipts) = block(&fixture());
    assert_eq!(
        verify_base_block(B256::ZERO, &header, &transactions, &receipts),
        Err(ProofError::AnchorMismatch)
    );
    assert_eq!(
        verify_base_block(anchor, &header, &transactions, &receipts[1..]),
        Err(ProofError::ReceiptCount)
    );
    assert_eq!(
        verify_base_block(anchor, &header, &transactions[1..], &receipts[1..]),
        Err(ProofError::TransactionRoot)
    );
    transactions.swap(0, 3);
    assert_eq!(
        verify_base_block(anchor, &header, &transactions, &receipts),
        Err(ProofError::TransactionRoot)
    );
    transactions.swap(0, 3);
    receipts.swap(0, 3);
    assert_eq!(
        verify_base_block(anchor, &header, &transactions, &receipts),
        Err(ProofError::ReceiptRoot)
    );
    receipts.swap(0, 3);
    // Truncate the logs in a receipt while keeping the transaction and block hash unchanged.
    let mut relayed = fixture()["receipts"].clone();
    let receipt = relayed
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| !row["logs"].as_array().unwrap().is_empty())
        .unwrap();
    receipt["logs"].as_array_mut().unwrap().pop();
    let truncated: Vec<OpReceiptEnvelope> = serde_json::from_value(relayed).unwrap();
    assert_eq!(
        verify_base_block(anchor, &header, &transactions, &truncated),
        Err(ProofError::ReceiptRoot)
    );
}

#[test]
fn refuses_non_base_chain_id_even_with_matching_roots() {
    let mut recorded = fixture();
    // Keep both OP deposits and a Base legacy transaction before the first typed user tx.
    let transfer = &mut recorded["block"]["transactions"][3];
    assert_eq!(transfer["type"], "0x2");
    assert_eq!(transfer["chainId"], "0x2105");
    transfer["chainId"] = serde_json::json!("0x1");
    let (_, mut header, transactions, receipts) = block(&recorded);
    header.transactions_root = calculate_transaction_root(&transactions);
    assert_eq!(
        verify_base_block(header.hash_slow(), &header, &transactions, &receipts),
        Err(ProofError::ChainId {
            transaction_index: 3
        })
    );
}

#[test]
fn refuses_duplicate_transaction_identity_even_with_matching_roots() {
    let (_, mut header, transactions, receipts) = block(&fixture());
    let duplicate_transactions = [transactions[0].clone(), transactions[0].clone()];
    let duplicate_receipts = [receipts[0].clone(), receipts[0].clone()];
    header.transactions_root = calculate_transaction_root(&duplicate_transactions);
    header.receipts_root = calculate_receipt_root(&duplicate_receipts);
    assert_eq!(
        verify_base_block(
            header.hash_slow(),
            &header,
            &duplicate_transactions,
            &duplicate_receipts
        ),
        Err(ProofError::DuplicateTransaction {
            transaction_index: 1
        }),
    );
}

#[test]
fn obtains_log_identity_from_consensus_when_rpc_metadata_is_relabelled() {
    let mut fixture = fixture();
    let (anchor, header, transactions, original_receipts) = block(&fixture);
    let expected = verify_base_block(anchor, &header, &transactions, &original_receipts).unwrap();

    let row = fixture["receipts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| !row["logs"].as_array().unwrap().is_empty())
        .unwrap();
    row["logs"][0]["transactionHash"] = serde_json::json!(B256::ZERO);
    row["logs"][0]["logIndex"] = serde_json::json!("0xffff");

    let updated_receipts: Vec<OpReceiptEnvelope> =
        serde_json::from_value(fixture["receipts"].clone()).unwrap();
    let logs = verify_base_block(anchor, &header, &transactions, &updated_receipts).unwrap();
    assert_ne!(expected[0].transaction_hash, B256::ZERO);
    assert_eq!(expected, logs);
}

fn quantity(value: &Value) -> usize {
    usize::from_str_radix(value.as_str().unwrap().strip_prefix("0x").unwrap(), 16).unwrap()
}

#[test]
fn requires_exact_candidates_and_every_height_including_empty_blocks() {
    let fixture = fixture();
    let (anchor, header, transactions, receipts) = block(&fixture);
    // The second block is a synthetic continuation with independently computed empty roots.
    let empty = Header {
        number: header.number + 1,
        parent_hash: anchor,
        transactions_root: calculate_transaction_root::<OpTxEnvelope>(&[]),
        receipts_root: calculate_receipt_root::<OpReceiptEnvelope>(&[]),
        ..Default::default()
    };
    let empty_hash = empty.hash_slow();
    let request = BaseInterval {
        from: header.number,
        to: empty.number,
        parent_hash: header.parent_hash,
        address: address!("833589fcd6edb6e08f4c7c32d4f71b54bda02913"),
        topic0: b256!("ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"),
    };
    let blocks = [
        BlockInput {
            anchored_hash: anchor,
            header: &header,
            transactions: &transactions,
            receipts: &receipts,
        },
        BlockInput {
            anchored_hash: empty_hash,
            header: &empty,
            transactions: &[],
            receipts: &[],
        },
    ];

    // Construct the gateway's candidates from the supplied RPC log fields.
    let topic = format!("{:#x}", request.topic0);
    let emitter = format!("{:#x}", request.address);
    let rows: Vec<_> = fixture["receipts"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|row| row["logs"].as_array().unwrap())
        .filter(|log| log["address"] == emitter && log["topics"][0] == topic)
        .collect();
    let payloads: Vec<Log> = rows
        .iter()
        .map(|row| serde_json::from_value((**row).clone()).unwrap())
        .collect();
    let candidates: Vec<_> = rows
        .iter()
        .zip(&payloads)
        .map(|(row, log)| BlockLog {
            block_number: quantity(&row["blockNumber"]) as u64,
            block_hash: hash(&row["blockHash"]),
            transaction_hash: hash(&row["transactionHash"]),
            transaction_index: quantity(&row["transactionIndex"]),
            log_index: quantity(&row["logIndex"]),
            log,
        })
        .collect();
    assert_eq!(candidates.len(), 20);
    let result = verify_base_interval(request, &blocks, &candidates).unwrap();
    assert_eq!(result.tip(), (request.to, empty_hash));
    assert_eq!(result.logs(), candidates);

    assert_eq!(
        verify_base_interval(request, &blocks[..1], &candidates),
        Err(IntervalError::BlockCount)
    );
    let empty_only = BaseInterval {
        from: empty.number,
        parent_hash: anchor,
        ..request
    };
    let valid_empty = verify_base_interval(empty_only, &blocks[1..], &[]).unwrap();
    assert_eq!(valid_empty.tip(), (empty.number, empty_hash));
    assert!(valid_empty.logs().is_empty());
    let nonmatching = BaseInterval {
        address: Address::ZERO,
        ..request
    };
    let valid_nonmatching = verify_base_interval(nonmatching, &blocks, &[]).unwrap();
    assert_eq!(valid_nonmatching.tip(), (empty.number, empty_hash));
    assert!(valid_nonmatching.logs().is_empty());

    assert_eq!(
        verify_base_interval(request, &blocks, &candidates[1..]),
        Err(IntervalError::LogCount {
            expected: 20,
            actual: 19
        })
    );
    assert_eq!(
        verify_base_interval(request, &blocks, &[]),
        Err(IntervalError::LogCount {
            expected: 20,
            actual: 0
        })
    );
    let mut reordered = candidates.clone();
    reordered.swap(0, 1);
    assert_eq!(
        verify_base_interval(request, &blocks, &reordered),
        Err(IntervalError::LogMismatch { index: 0 })
    );
    let mut duplicated = candidates.clone();
    duplicated[1] = duplicated[0];
    assert_eq!(
        verify_base_interval(request, &blocks, &duplicated),
        Err(IntervalError::LogMismatch { index: 1 })
    );
    let mut wrong_identity = candidates.clone();
    wrong_identity[0].transaction_hash = B256::ZERO;
    let mut changed_payload = candidates[0].log.clone();
    changed_payload.data.data = Bytes::from_static(b"incorrect");
    let mut different_data = candidates.clone();
    different_data[0].log = &changed_payload;
    assert_eq!(
        verify_base_interval(request, &blocks, &different_data),
        Err(IntervalError::LogMismatch { index: 0 })
    );
    assert_eq!(
        verify_base_interval(request, &blocks, &wrong_identity),
        Err(IntervalError::LogMismatch { index: 0 })
    );

    let requests_wrong_parent = BaseInterval {
        parent_hash: B256::ZERO,
        ..request
    };
    assert_eq!(
        verify_base_interval(requests_wrong_parent, &blocks, &candidates),
        Err(IntervalError::ParentHash {
            block: request.from
        })
    );
    let swapped = [BlockInput { ..blocks[1] }, BlockInput { ..blocks[0] }];
    assert_eq!(
        verify_base_interval(request, &swapped, &candidates),
        Err(IntervalError::BlockNumber {
            expected: request.from,
            actual: request.to
        })
    );
}

#[test]
fn refuses_per_receipt_bloom_mismatch_after_resealing_commitments() {
    let mut recorded = fixture();
    let (_, _, _, original_receipts) = block(&recorded);
    let zero = alloy_primitives::Bloom::ZERO;
    assert_ne!(original_receipts[3].logs_bloom(), &zero);
    recorded["receipts"][3]["logsBloom"] = serde_json::json!(zero);
    let (_, mut header, transactions, receipts) = block(&recorded);
    assert_eq!(receipts[3].logs_bloom(), &zero);
    assert!(!receipts[3].logs().is_empty());
    header.receipts_root = calculate_receipt_root(&receipts);
    assert_eq!(
        verify_base_block(header.hash_slow(), &header, &transactions, &receipts),
        Err(ProofError::ReceiptBloom {
            transaction_index: 3
        })
    );
}

#[test]
fn refuses_header_bloom_mismatch_after_resealing_commitments() {
    let (_, mut header, transactions, receipts) = block(&fixture());
    let zero = alloy_primitives::Bloom::ZERO;
    assert_ne!(header.logs_bloom, zero);
    header.logs_bloom = zero;
    assert_eq!(
        verify_base_block(header.hash_slow(), &header, &transactions, &receipts),
        Err(ProofError::BlockBloom)
    );
}
