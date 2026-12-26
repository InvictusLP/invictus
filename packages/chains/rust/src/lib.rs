//! Consensus proofs for chain ingestion.

use std::collections::HashSet;

use alloy_consensus::{
    Header, ReceiptEnvelope, TxEnvelope, TxReceipt,
    proofs::{calculate_receipt_root, calculate_transaction_root},
};
use alloy_eips::Encodable2718;
use alloy_primitives::{B256, Log, keccak256};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProofError {
    AnchorMismatch,
    ReceiptCount,
    TransactionRoot,
    ReceiptRoot,
    DuplicateTransaction { transaction_index: usize },
    ReceiptType { transaction_index: usize },
}

#[derive(Debug, Eq, PartialEq)]
pub struct VerifiedLog<'a> {
    pub block_number: u64,
    pub block_hash: B256,
    pub transaction_hash: B256,
    pub transaction_index: usize,
    pub log_index: usize,
    pub log: &'a Log,
}

/// Verifies one Base block against a trusted block hash from the caller.
/// Input envelopes are ordered by transaction position. RPC-assigned transaction
/// hashes and log indices cannot authenticate a receipt, so identities come
/// from the committed envelopes and positions. The caller bounds and decodes
/// the input and supplies the canonical anchor.
pub fn verify_base_block<'a>(
    anchored_hash: B256,
    header: &Header,
    transactions: &[OpTxEnvelope],
    receipts: &'a [OpReceiptEnvelope],
) -> Result<Vec<VerifiedLog<'a>>, ProofError> {
    verify_block(anchored_hash, header, transactions, receipts)
}

/// Verifies an Ethereum block against the caller's canonical hash using
/// size-bounded, ordered Ethereum transaction and receipt envelopes.
pub fn verify_ethereum_block<'a>(
    anchored_hash: B256,
    header: &Header,
    transactions: &[TxEnvelope],
    receipts: &'a [ReceiptEnvelope],
) -> Result<Vec<VerifiedLog<'a>>, ProofError> {
    verify_block(anchored_hash, header, transactions, receipts)
}

fn verify_block<'a>(
    anchored_hash: B256,
    header: &Header,
    transactions: &[impl Encodable2718],
    receipts: &'a [impl Encodable2718 + TxReceipt<Log = Log>],
) -> Result<Vec<VerifiedLog<'a>>, ProofError> {
    if header.hash_slow() != anchored_hash {
        return Err(ProofError::AnchorMismatch);
    }
    if transactions.len() != receipts.len() {
        return Err(ProofError::ReceiptCount);
    }
    if calculate_transaction_root(transactions) != header.transactions_root {
        return Err(ProofError::TransactionRoot);
    }
    if calculate_receipt_root(receipts) != header.receipts_root {
        return Err(ProofError::ReceiptRoot);
    }

    let mut transaction_hashes = HashSet::with_capacity(transactions.len());
    let mut logs = Vec::new();
    for (transaction_index, (transaction, receipt)) in transactions.iter().zip(receipts).enumerate()
    {
        let transaction_hash = keccak256(transaction.encoded_2718());
        if !transaction_hashes.insert(transaction_hash) {
            return Err(ProofError::DuplicateTransaction { transaction_index });
        }
        if transaction.ty() != receipt.ty() {
            return Err(ProofError::ReceiptType { transaction_index });
        }
        for log in receipt.logs() {
            logs.push(VerifiedLog {
                block_number: header.number,
                block_hash: anchored_hash,
                transaction_hash,
                transaction_index,
                log_index: logs.len(),
                log,
            });
        }
    }
    Ok(logs)
}
