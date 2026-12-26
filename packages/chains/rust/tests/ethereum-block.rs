use alloy_consensus::{
    Header, Receipt, ReceiptEnvelope, SignableTransaction, TxEip1559, TxEnvelope, TxLegacy,
    proofs::{calculate_receipt_root, calculate_transaction_root},
};
use alloy_primitives::{Address, B256, Log, Signature, U256};
use invictus_chain_proof::{ProofError, verify_ethereum_block};

#[test]
fn verifies_ethereum_legacy_and_typed_receipts_in_consensus_order() {
    let signature = Signature::new(U256::from(1), U256::from(2), false);
    let transactions: [TxEnvelope; 2] = [
        TxLegacy {
            chain_id: Some(1),
            ..Default::default()
        }
        .into_signed(signature)
        .into(),
        TxEip1559 {
            chain_id: 1,
            ..Default::default()
        }
        .into_signed(signature)
        .into(),
    ];
    let first_log = Log::new_unchecked(
        Address::ZERO,
        vec![B256::repeat_byte(1)],
        Default::default(),
    );
    let second_log = Log::new_unchecked(
        Address::ZERO,
        vec![B256::repeat_byte(2)],
        Default::default(),
    );
    let receipts = [
        ReceiptEnvelope::Legacy(
            Receipt {
                status: true.into(),
                cumulative_gas_used: 25_000,
                logs: vec![first_log.clone()],
            }
            .with_bloom(),
        ),
        ReceiptEnvelope::Eip1559(
            Receipt {
                status: true.into(),
                cumulative_gas_used: 50_000,
                logs: vec![second_log.clone()],
            }
            .with_bloom(),
        ),
    ];
    let header = Header {
        number: 1,
        transactions_root: calculate_transaction_root(&transactions),
        receipts_root: calculate_receipt_root(&receipts),
        ..Default::default()
    };
    let anchor = header.hash_slow();
    let logs = verify_ethereum_block(anchor, &header, &transactions, &receipts).unwrap();
    assert_eq!(logs.len(), 2);
    for (index, (verified, log)) in logs.iter().zip([first_log, second_log]).enumerate() {
        assert_eq!(verified.block_number, header.number);
        assert_eq!(verified.block_hash, anchor);
        assert_eq!(verified.transaction_hash, *transactions[index].tx_hash());
        assert_eq!(verified.transaction_index, index);
        assert_eq!(verified.log_index, index);
        assert_eq!(*verified.log, log);
    }

    let reordered = [receipts[1].clone(), receipts[0].clone()];
    assert_eq!(
        verify_ethereum_block(anchor, &header, &transactions, &reordered),
        Err(ProofError::ReceiptRoot)
    );
}
