//! Consensus proofs for chain ingestion.

mod interval;
pub mod packet;
pub mod rpc;

pub use interval::{
    BaseInterval, BlockInput, IntervalError, VerifiedInterval, verify_base_interval,
};
pub mod market_batch;
pub mod solana_trace;

use std::collections::HashSet;

use alloy_consensus::{
    Header, Transaction, TxReceipt,
    proofs::{calculate_receipt_root, calculate_transaction_root},
};
use alloy_eips::{Encodable2718, Typed2718};
use alloy_primitives::{B256, Bloom, Log, keccak256, logs_bloom};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};

const BASE_CHAIN_ID: u64 = 8453;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProofError {
    AnchorMismatch,
    ReceiptCount,
    TransactionRoot,
    ReceiptRoot,
    DuplicateTransaction {
        transaction_index: usize,
    },
    ChainId {
        transaction_index: usize,
    },
    ReceiptType {
        transaction_index: usize,
    },
    ReceiptStatus {
        transaction_index: usize,
    },
    ReceiptBloom {
        transaction_index: usize,
    },
    ReceiptLogTopics {
        transaction_index: usize,
        receipt_log_index: usize,
    },
    BlockBloom,
    FailedReceiptLogs {
        transaction_index: usize,
    },
    ReceiptGasOrder {
        transaction_index: usize,
    },
    TransactionGasLimit {
        transaction_index: usize,
    },
    BlockGasUsed,
    BlockGasLimit,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BlockLog<'a> {
    pub block_number: u64,
    pub block_hash: B256,
    pub transaction_hash: B256,
    pub transaction_index: usize,
    pub log_index: usize,
    pub log: &'a Log,
}

// Preserve the original block verifier's public name for market batch consumers.
pub use BlockLog as VerifiedLog;

/// Verifies one Base block against a trusted block hash from the caller.
/// Input envelopes are ordered by transaction position. RPC-assigned transaction
/// hashes and log indices cannot authenticate a receipt, so identities come
/// from the committed envelopes and positions. The caller bounds and decodes
/// the input and supplies its independently established canonical anchor. A
/// self-computed header hash is not evidence of canonicality or finality.
pub fn verify_base_block<'a>(
    anchored_hash: B256,
    header: &Header,
    transactions: &[OpTxEnvelope],
    receipts: &'a [OpReceiptEnvelope],
) -> Result<Vec<BlockLog<'a>>, ProofError> {
    verify_block(BASE_CHAIN_ID, anchored_hash, header, transactions, receipts)
}

fn verify_block<'a>(
    chain: u64,
    anchored_hash: B256,
    header: &Header,
    transactions: &[OpTxEnvelope],
    receipts: &'a [OpReceiptEnvelope],
) -> Result<Vec<BlockLog<'a>>, ProofError> {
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
    let mut cumulative_gas = 0u64;
    let mut block_bloom = Bloom::ZERO;
    for (transaction_index, (transaction, receipt)) in transactions.iter().zip(receipts).enumerate()
    {
        // OP system envelopes and unprotected legacy transactions have no committed chain ID.
        if transaction.chain_id().is_some_and(|id| id != chain) {
            return Err(ProofError::ChainId { transaction_index });
        }
        let transaction_hash = keccak256(transaction.encoded_2718());
        if !transaction_hashes.insert(transaction_hash) {
            return Err(ProofError::DuplicateTransaction { transaction_index });
        }
        if transaction.ty() != receipt.ty() {
            return Err(ProofError::ReceiptType { transaction_index });
        }
        // Base receipts commit an EIP-658 status. The generic envelope's
        // boolean adapter coerces a legacy post-state receipt into success.
        let status = receipt
            .status_or_post_state()
            .as_eip658()
            .ok_or(ProofError::ReceiptStatus { transaction_index })?;
        if !status && !receipt.logs().is_empty() {
            return Err(ProofError::FailedReceiptLogs { transaction_index });
        }
        let next_cumulative = receipt.cumulative_gas_used();
        let gas_used = next_cumulative
            .checked_sub(cumulative_gas)
            .ok_or(ProofError::ReceiptGasOrder { transaction_index })?;
        if gas_used > transaction.gas_limit() {
            return Err(ProofError::TransactionGasLimit { transaction_index });
        }
        cumulative_gas = next_cumulative;
        // LOG0 through LOG4 bound all logs, not only the pool event we retain.
        if let Some(receipt_log_index) = receipt.logs().iter().position(|log| !log.data.is_valid())
        {
            return Err(ProofError::ReceiptLogTopics {
                transaction_index,
                receipt_log_index,
            });
        }
        let receipt_bloom = logs_bloom(receipt.logs());
        if &receipt_bloom != receipt.logs_bloom() {
            return Err(ProofError::ReceiptBloom { transaction_index });
        }
        block_bloom.accrue_bloom(&receipt_bloom);
        for log in receipt.logs() {
            logs.push(BlockLog {
                block_number: header.number,
                block_hash: anchored_hash,
                transaction_hash,
                transaction_index,
                log_index: logs.len(),
                log,
            });
        }
    }
    if cumulative_gas != header.gas_used {
        return Err(ProofError::BlockGasUsed);
    }
    if cumulative_gas > header.gas_limit {
        return Err(ProofError::BlockGasLimit);
    }
    if block_bloom != header.logs_bloom {
        return Err(ProofError::BlockBloom);
    }
    Ok(logs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shadow_proofs_bind_typed_transactions_to_the_requested_chain() {
        let recorded: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/base-64962255.jsonl")).unwrap();
        let mut tx = recorded["block"]["transactions"][3].clone();
        tx["chainId"] = serde_json::json!("0x1");
        let transactions: [OpTxEnvelope; 1] = [serde_json::from_value(tx).unwrap()];
        let receipts: [OpReceiptEnvelope; 1] =
            [serde_json::from_value(recorded["receipts"][3].clone()).unwrap()];
        let header = Header {
            transactions_root: calculate_transaction_root(&transactions),
            receipts_root: calculate_receipt_root(&receipts),
            gas_used: receipts[0].cumulative_gas_used(),
            gas_limit: transactions[0].gas_limit(),
            logs_bloom: *receipts[0].logs_bloom(),
            ..Header::default()
        };
        let verify =
            |chain| verify_block(chain, header.hash_slow(), &header, &transactions, &receipts);
        assert_eq!(
            verify(BASE_CHAIN_ID),
            Err(ProofError::ChainId {
                transaction_index: 0
            })
        );
        assert_eq!(
            verify(31337),
            Err(ProofError::ChainId {
                transaction_index: 0
            })
        );
        assert!(verify(1).is_ok());
    }
}
