use alloy_consensus::Header;
use alloy_primitives::{Address, B256};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};

use crate::{BlockLog, ProofError, verify_block};

/// An inclusive planned interval and the fixed emitter and event selector of the RPC query.
#[derive(Clone, Copy, Debug)]
pub struct BaseInterval {
    pub from: u64,
    pub to: u64,
    pub parent_hash: B256,
    pub address: Address,
    pub topic0: B256,
}

/// Block body and receipts from the read endpoint. The caller gets the anchor independently.
pub struct BlockInput<'a> {
    pub anchored_hash: B256,
    pub header: &'a Header,
    pub transactions: &'a [OpTxEnvelope],
    pub receipts: &'a [OpReceiptEnvelope],
}

#[derive(Debug, Eq, PartialEq)]
pub enum IntervalError {
    BlockCount,
    BlockNumber { expected: u64, actual: u64 },
    ParentHash { block: u64 },
    BlockProof { block: u64, error: ProofError },
    LogCount { expected: usize, actual: usize },
    LogMismatch { index: usize },
}

#[derive(Debug, Eq, PartialEq)]
pub struct VerifiedInterval<'a> {
    tip: (u64, B256),
    logs: Vec<BlockLog<'a>>,
}

impl<'a> VerifiedInterval<'a> {
    pub fn tip(&self) -> (u64, B256) {
        self.tip
    }

    pub fn logs(&self) -> &[BlockLog<'a>] {
        &self.logs
    }
}

/// Compares an ordered getLogs response with logs from independently anchored, contiguous blocks.
/// The caller supplies the planned bounds and prior anchor and bounds I/O and decoded inputs.
/// An empty response is valid only if every planned block is present and has no matching logs.
pub fn verify_base_interval<'a>(
    request: BaseInterval,
    blocks: &[BlockInput<'a>],
    candidates: &[BlockLog<'_>],
) -> Result<VerifiedInterval<'a>, IntervalError> {
    verify_interval(crate::BASE_CHAIN_ID, request, blocks, candidates)
}

pub(crate) fn verify_interval<'a>(
    chain: u64,
    request: BaseInterval,
    blocks: &[BlockInput<'a>],
    candidates: &[BlockLog<'_>],
) -> Result<VerifiedInterval<'a>, IntervalError> {
    let count = request
        .to
        .checked_sub(request.from)
        .and_then(|span| span.checked_add(1));
    if count != u64::try_from(blocks.len()).ok() || count.is_none() {
        return Err(IntervalError::BlockCount);
    }

    let mut parent = request.parent_hash;
    let mut logs = Vec::new();
    for (number, block) in (request.from..=request.to).zip(blocks) {
        if block.header.number != number {
            return Err(IntervalError::BlockNumber {
                expected: number,
                actual: block.header.number,
            });
        }
        if block.header.parent_hash != parent {
            return Err(IntervalError::ParentHash { block: number });
        }
        let proven = verify_block(
            chain,
            block.anchored_hash,
            block.header,
            block.transactions,
            block.receipts,
        )
        .map_err(|error| IntervalError::BlockProof {
            block: number,
            error,
        })?;
        logs.extend(proven.into_iter().filter(|item| {
            item.log.address == request.address
                && item.log.data.topics().first() == Some(&request.topic0)
        }));
        parent = block.anchored_hash;
    }

    if logs.len() != candidates.len() {
        return Err(IntervalError::LogCount {
            expected: logs.len(),
            actual: candidates.len(),
        });
    }
    if let Some(index) = logs
        .iter()
        .zip(candidates)
        .position(|(verified, candidate)| verified != candidate)
    {
        return Err(IntervalError::LogMismatch { index });
    }
    Ok(VerifiedInterval {
        tip: (request.to, parent),
        logs,
    })
}
