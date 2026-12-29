use alloy_consensus::Header;
use alloy_primitives::{Address, B256, address, b256};
use invictus_chain_proof::{
    ProofError,
    market_batch::{Admission, BatchError, BlockPoint, Cursor, Retained, prepare_base_v3_swaps},
};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};
use serde_json::Value;

const POOL: Address = address!("9331f571f79d1e186a095c93756b5680a43932ac");
const ANCHOR: B256 = b256!("920e28c7de6aed9261b8365af466d9c445129d49fc49b218977e4174859473ad");
const PARENT: B256 = b256!("a5bd137411dbc12707ac8e14ded8a6ee67126b904b4290ea72ea8dd84dad34ce");
const HEIGHT: i64 = 64_962_255;

fn archived() -> (Header, Vec<OpTxEnvelope>, Vec<OpReceiptEnvelope>) {
    let source: Value = serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    (
        serde_json::from_value(source["block"].clone()).unwrap(),
        serde_json::from_value(source["block"]["transactions"].clone()).unwrap(),
        serde_json::from_value(source["receipts"].clone()).unwrap(),
    )
}

fn parent(pool: Address) -> Cursor {
    Cursor {
        pool,
        block: BlockPoint {
            height: HEIGHT - 1,
            hash: PARENT,
        },
        revision: 8,
    }
}

#[test]
fn authentic_base_swaps_map_to_exact_persisted_positions_and_amounts() {
    let (header, transactions, receipts) = archived();
    let batch = prepare_base_v3_swaps(POOL, ANCHOR, &header, &transactions, &receipts).unwrap();
    let [a, b] = batch.rows() else {
        panic!("expected both recorded Base V3 swaps")
    };
    assert_eq!((a.tx_index, a.event_index, a.event_ordinal), (2, 2, 3));
    assert_eq!((b.tx_index, b.event_index, b.event_ordinal), (3, 5, 6));
    assert_eq!(
        a.tx_hash,
        b256!("cf6498ec9660f182518fbae36816d660d61963184db94b891b2b2a26d60c1266")
    );
    assert_eq!(
        b.tx_hash,
        b256!("6fd74b0d69a9eb40b626a5d458d4b8ac80d56082759b6847d3126f55e6380a82")
    );
    assert_eq!(
        (a.amount0.as_str(), a.amount1.as_str()),
        ("-136383376", "450575733730803733035")
    );
    assert_eq!(
        (b.amount0.as_str(), b.amount1.as_str()),
        ("-192567779", "637206818861143862806")
    );
    assert_eq!(b.sqrt_price, "144152286364961913669269895529428418");
    assert_eq!(b.liquidity, "376176551263278749");
    assert_eq!(b.tick, 288295);
    let expected_block = BlockPoint {
        height: HEIGHT,
        hash: ANCHOR,
    };
    assert!(batch.rows().iter().all(|r| r.pool == POOL
        && r.block == expected_block
        && r.timestamp == 1_796_182_826
        && r.decoder_rev == 1));
}

#[test]
fn base_market_batch_replay_is_exact_and_refuses_torn_or_changed_durable_state() {
    let (header, transactions, receipts) = archived();
    let batch = prepare_base_v3_swaps(POOL, ANCHOR, &header, &transactions, &receipts).unwrap();
    let prior = parent(POOL);
    let Admission::Commit {
        expected,
        next,
        receipt,
    } = batch.reconcile(prior, prior, Retained::Vacant).unwrap()
    else {
        panic!("expected unsigned commit plan")
    };
    assert_eq!(expected, prior);
    assert_eq!(
        next.block,
        BlockPoint {
            height: HEIGHT,
            hash: ANCHOR
        }
    );
    assert_eq!(next.revision, 9);

    let retained = Retained::Present {
        receipt: Some(receipt),
        rows: batch.rows(),
    };
    assert_eq!(
        batch.reconcile(prior, next, retained),
        Ok(Admission::ExactReplay)
    );
    assert_eq!(
        batch.reconcile(prior, prior, retained),
        Err(BatchError::UncommittedTarget)
    );
    assert_eq!(
        batch.reconcile(prior, next, Retained::Vacant),
        Err(BatchError::IncompleteReplay)
    );
    assert_eq!(
        batch.reconcile(
            prior,
            next,
            Retained::Present {
                receipt: None,
                rows: batch.rows()
            }
        ),
        Err(BatchError::IncompleteReplay)
    );
    let mut swapped = batch.rows().to_vec();
    swapped.swap(0, 1);
    assert_eq!(
        batch.reconcile(
            prior,
            next,
            Retained::Present {
                receipt: Some(receipt),
                rows: &swapped
            }
        ),
        Err(BatchError::ConflictingReplay)
    );
    let mut changed = batch.rows().to_vec();
    changed[0].amount0 = "0".into();
    for (wrong_receipt, rows) in [
        (receipt, &changed[..]),
        (receipt, &batch.rows()[..1]),
        (B256::ZERO, batch.rows()),
    ] {
        assert_eq!(
            batch.reconcile(
                prior,
                next,
                Retained::Present {
                    receipt: Some(wrong_receipt),
                    rows
                }
            ),
            Err(BatchError::ConflictingReplay)
        );
    }
    assert_eq!(
        batch.reconcile(
            prior,
            Cursor {
                revision: 11,
                ..next
            },
            retained
        ),
        Err(BatchError::StaleCursor)
    );
    assert_eq!(
        batch.reconcile(parent(Address::repeat_byte(0xe9)), next, retained),
        Err(BatchError::WrongParent)
    );
}

#[test]
fn empty_scope_needs_its_own_receipt_and_incomplete_input_produces_no_batch() {
    let (header, transactions, receipts) = archived();
    // Deliberately synthetic scope over the identical real archive, not a registry claim.
    let unknown_pool = Address::repeat_byte(0xee);
    let quiet =
        prepare_base_v3_swaps(unknown_pool, ANCHOR, &header, &transactions, &receipts).unwrap();
    assert!(quiet.rows().is_empty());
    let prior = parent(unknown_pool);
    let Admission::Commit { next, receipt, .. } =
        quiet.reconcile(prior, prior, Retained::Vacant).unwrap()
    else {
        panic!("expected scope receipt")
    };
    assert_eq!(
        quiet.reconcile(prior, next, Retained::Vacant),
        Err(BatchError::IncompleteReplay)
    );
    assert_eq!(
        quiet.reconcile(
            prior,
            next,
            Retained::Present {
                receipt: Some(receipt),
                rows: &[]
            }
        ),
        Ok(Admission::ExactReplay)
    );
    assert!(matches!(
        prepare_base_v3_swaps(POOL, ANCHOR, &header, &transactions, &receipts[..34]),
        Err(BatchError::Proof(ProofError::ReceiptCount))
    ));
}

#[test]
fn gas_limit_binds_swap_receipts_to_their_transactions() {
    let mut source: Value =
        serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    let (mut header, _, receipts) = archived();
    let delta = receipts[3].cumulative_gas_used() - receipts[2].cumulative_gas_used();
    assert_eq!(delta, 126_630);
    for limit in [delta, delta - 1] {
        source["block"]["transactions"][3]["gas"] = format!("0x{limit:x}").into();
        let transactions: Vec<OpTxEnvelope> =
            serde_json::from_value(source["block"]["transactions"].clone()).unwrap();
        header.transactions_root =
            alloy_consensus::proofs::calculate_transaction_root(&transactions);

        let result =
            prepare_base_v3_swaps(POOL, header.hash_slow(), &header, &transactions, &receipts);
        if limit == delta {
            assert_eq!(result.unwrap().rows().len(), 2);
        } else {
            assert_eq!(
                result.unwrap_err(),
                BatchError::Proof(ProofError::TransactionGasLimit {
                    transaction_index: 3
                })
            );
        }
    }
}

#[test]
fn decreasing_cumulative_gas_cannot_project_coverage() {
    let mut source: Value =
        serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    let (mut header, transactions, mut receipts) = archived();
    let previous = receipts[2].cumulative_gas_used();
    source["receipts"][3]["cumulativeGasUsed"] = format!("0x{:x}", previous - 1).into();
    receipts[3] = serde_json::from_value(source["receipts"][3].clone()).unwrap();
    header.receipts_root = alloy_consensus::proofs::calculate_receipt_root(&receipts);

    assert_eq!(
        prepare_base_v3_swaps(POOL, header.hash_slow(), &header, &transactions, &receipts)
            .unwrap_err(),
        BatchError::Proof(ProofError::ReceiptGasOrder {
            transaction_index: 3
        })
    );
}

#[test]
fn final_receipt_gas_must_match_the_header_and_fit_the_block_limit() {
    let (header, transactions, receipts) = archived();
    let mut wrong_total = header.clone();
    wrong_total.gas_used -= 1;
    let mut limited = header;
    limited.gas_limit = limited.gas_used - 1;
    for (header, error) in [
        (wrong_total, ProofError::BlockGasUsed),
        (limited, ProofError::BlockGasLimit),
    ] {
        assert_eq!(
            prepare_base_v3_swaps(POOL, header.hash_slow(), &header, &transactions, &receipts)
                .unwrap_err(),
            BatchError::Proof(error)
        );
    }
}

#[test]
fn matching_commitments_cannot_turn_failed_or_unknown_receipts_into_swap_coverage() {
    let source: Value = serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    let (header, transactions, receipts) = archived();
    // The same real archive has failed receipts with no logs; both actual swaps remain readable.
    assert!(
        receipts
            .iter()
            .any(|receipt| !receipt.status() && receipt.logs().is_empty())
    );
    assert_eq!(
        prepare_base_v3_swaps(POOL, ANCHOR, &header, &transactions, &receipts)
            .unwrap()
            .rows()
            .len(),
        2
    );

    for (status, root, expected) in [
        (
            Some("0x0"),
            None,
            ProofError::FailedReceiptLogs {
                transaction_index: 3,
            },
        ),
        (
            None,
            Some("0x1111111111111111111111111111111111111111111111111111111111111111"),
            ProofError::ReceiptStatus {
                transaction_index: 3,
            },
        ),
    ] {
        let mut header = header.clone();
        let mut receipts = receipts.clone();
        let receipt = &mut source["receipts"][3].clone();
        let fields = receipt.as_object_mut().unwrap();
        fields.remove("status");
        if let Some(status) = status {
            fields.insert("status".into(), status.into());
        }
        if let Some(root) = root {
            fields.insert("root".into(), root.into());
        }
        receipts[3] = serde_json::from_value(receipt.clone()).unwrap();
        header.receipts_root = alloy_consensus::proofs::calculate_receipt_root(&receipts);
        let result =
            prepare_base_v3_swaps(POOL, header.hash_slow(), &header, &transactions, &receipts);
        assert_eq!(result.unwrap_err(), BatchError::Proof(expected));
    }
}

#[test]
fn unrelated_receipt_log_topics_are_bounded_before_market_coverage() {
    let source: Value = serde_json::from_str(include_str!("fixtures/base-64962255.jsonl")).unwrap();
    let (header, transactions, receipts) = archived();
    assert_eq!(
        prepare_base_v3_swaps(POOL, ANCHOR, &header, &transactions, &receipts)
            .unwrap()
            .rows()
            .len(),
        2
    );

    for count in [4, 5] {
        let mut header = header.clone();
        let mut receipts = receipts.clone();
        let mut recorded = source["receipts"][3].clone();
        // This is the independent USDC Transfer, not the selected pool's Swap.
        assert_ne!(recorded["logs"][0]["address"], POOL.to_string());
        let topics = recorded["logs"][0]["topics"].as_array_mut().unwrap();
        assert_eq!(topics.len(), 3);
        for index in 3..count {
            topics.push(serde_json::json!(B256::repeat_byte(
                u8::try_from(index).unwrap()
            )));
        }
        let logs: Vec<alloy_primitives::Log> =
            serde_json::from_value(recorded["logs"].clone()).unwrap();
        assert_eq!(logs[0].topics().len(), count);
        recorded["logsBloom"] = serde_json::json!(alloy_primitives::logs_bloom(&logs));
        receipts[3] = serde_json::from_value(recorded).unwrap();
        header.receipts_root = alloy_consensus::proofs::calculate_receipt_root(&receipts);
        header.logs_bloom = alloy_primitives::Bloom::ZERO;
        for receipt in &receipts {
            header.logs_bloom.accrue_bloom(receipt.logs_bloom());
        }

        let outcome =
            prepare_base_v3_swaps(POOL, header.hash_slow(), &header, &transactions, &receipts);
        if count == 4 {
            assert_eq!(outcome.unwrap().rows().len(), 2);
        } else {
            assert_eq!(
                outcome.unwrap_err(),
                BatchError::Proof(ProofError::ReceiptLogTopics {
                    transaction_index: 3,
                    receipt_log_index: 0,
                })
            );
        }
    }
}
