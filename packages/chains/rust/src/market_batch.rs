//! Base Uniswap v3 receipt-to-market admission for one already-enrolled pool.
//! No database write or lease/finality proof; callers must supply those boundaries.

use crate::{ProofError, VerifiedLog, verify_base_block};
use alloy_consensus::{Header, Transaction};
use alloy_primitives::{Address, B256, keccak256};
use alloy_sol_types::{SolEvent, sol};
use op_alloy_consensus::{OpReceiptEnvelope, OpTxEnvelope};

const DECODER_REV: i16 = 1;

sol! {
    event Swap(
        address indexed sender,
        address indexed recipient,
        int256 amount0,
        int256 amount1,
        uint160 sqrtPriceX96,
        uint128 liquidity,
        int24 tick
    );
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BlockPoint {
    pub height: i64,
    pub hash: B256,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub pool: Address,
    pub block: BlockPoint,
    pub revision: i64,
}

/// Exact values for the corresponding market.swaps columns. Reserves, fee,
/// active bin and other unproven values must remain absent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapRow {
    pub pool: Address,
    pub block: BlockPoint,
    pub timestamp: i64,
    pub tx_hash: B256,
    pub tx_index: i32,
    pub event_index: i32,
    pub event_ordinal: i32,
    pub amount0: String,
    pub amount1: String,
    pub sqrt_price: String,
    pub liquidity: String,
    pub tick: i32,
    pub sender: Address,
    pub decoder_rev: i16,
}

#[derive(Debug)]
pub struct MarketBatch {
    parent: BlockPoint,
    block: BlockPoint,
    pool: Address,
    receipt: B256,
    rows: Vec<SwapRow>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum BatchError {
    InvalidInput,
    Bounds,
    Proof(ProofError),
    InvalidSwap,
    WrongParent,
    StaleCursor,
    UncommittedTarget,
    IncompleteReplay,
    ConflictingReplay,
}

/// A writer must derive this from the same locked transaction as the cursor.
/// Vacant means no receipt and no target-scope rows at the height on any fork.
/// An empty committed batch still has a receipt. Never derive this enum from a
/// transport response, an absent view, or a best-effort post-commit read.
#[derive(Debug, Clone, Copy)]
pub enum Retained<'a> {
    Vacant,
    Present {
        receipt: Option<B256>,
        /// The complete retained set, ordered by tx_index and event_index.
        rows: &'a [SwapRow],
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Admission {
    Commit {
        expected: Cursor,
        next: Cursor,
        receipt: B256,
    },
    ExactReplay,
}

fn swap_row(
    log: &VerifiedLog<'_>,
    pool: Address,
    block: BlockPoint,
    timestamp: i64,
) -> Result<SwapRow, BatchError> {
    if log.log.topics().len() != 3 || log.log.data.data.len() != 160 {
        return Err(BatchError::InvalidSwap);
    }
    let decoded = Swap::decode_log_validate(log.log).map_err(|_| BatchError::InvalidSwap)?;
    let s = decoded.data;
    let tick = s
        .tick
        .to_string()
        .parse::<i32>()
        .map_err(|_| BatchError::InvalidSwap)?;
    if s.sqrtPriceX96.is_zero() || !(-887_272..=887_272).contains(&tick) {
        return Err(BatchError::InvalidSwap);
    }
    let tx_index = i32::try_from(log.transaction_index).map_err(|_| BatchError::Bounds)?;
    let event_index = i32::try_from(log.log_index).map_err(|_| BatchError::Bounds)?;
    Ok(SwapRow {
        pool,
        block,
        timestamp,
        tx_hash: log.transaction_hash,
        tx_index,
        event_index,
        event_ordinal: event_index.checked_add(1).ok_or(BatchError::Bounds)?,
        amount0: s.amount0.to_string(),
        amount1: s.amount1.to_string(),
        sqrt_price: s.sqrtPriceX96.to_string(),
        liquidity: s.liquidity.to_string(),
        tick,
        sender: s.sender,
        decoder_rev: DECODER_REV,
    })
}

/// The caller establishes Base canonicality independently and supplies a
/// previously enrolled v3 pool. This validates complete block commitments and
/// projects only raw Swap rows: no inferred closing state or candle coverage.
pub fn prepare_base_v3_swaps(
    pool: Address,
    canonical: B256,
    header: &Header,
    transactions: &[OpTxEnvelope],
    receipts: &[OpReceiptEnvelope],
) -> Result<MarketBatch, BatchError> {
    let height = i64::try_from(header.number).map_err(|_| BatchError::InvalidInput)?;
    let timestamp = i64::try_from(header.timestamp).map_err(|_| BatchError::InvalidInput)?;
    if pool.is_zero()
        || canonical.is_zero()
        || header.parent_hash.is_zero()
        || height < 1
        || !(1..=253_402_300_799).contains(&timestamp)
    {
        return Err(BatchError::InvalidInput);
    }
    if transactions.len() > 12_000 || receipts.len() > 12_000 {
        return Err(BatchError::Bounds);
    }
    let tx_bytes = transactions
        .iter()
        .fold(0usize, |n, tx| n.saturating_add(tx.input().len()));
    if tx_bytes > 16 * 1024 * 1024 {
        return Err(BatchError::Bounds);
    }
    let mut counts = 0usize;
    let mut bytes = 0usize;
    for log in receipts.iter().flat_map(OpReceiptEnvelope::logs) {
        counts += 1;
        bytes = bytes
            .saturating_add(20)
            .saturating_add(log.topics().len().saturating_mul(32))
            .saturating_add(log.data.data.len());
        if counts > 40_000 || bytes > 16 * 1024 * 1024 {
            return Err(BatchError::Bounds);
        }
    }
    let logs =
        verify_base_block(canonical, header, transactions, receipts).map_err(BatchError::Proof)?;
    let block = BlockPoint {
        height,
        hash: canonical,
    };
    let rows = logs
        .iter()
        .filter(|log| {
            log.log.address == pool && log.log.topics().first() == Some(&Swap::SIGNATURE_HASH)
        })
        .map(|log| swap_row(log, pool, block, timestamp))
        .collect::<Result<Vec<_>, _>>()?;
    let mut key = b"invictus/base/uniswap-v3/raw-swaps/v1\0".to_vec();
    key.extend_from_slice(pool.as_slice());
    key.extend_from_slice(canonical.as_slice());
    key.extend_from_slice(&height.to_be_bytes());
    key.extend_from_slice(&DECODER_REV.to_be_bytes());

    Ok(MarketBatch {
        parent: BlockPoint {
            height: height - 1,
            hash: header.parent_hash,
        },
        block,
        pool,
        receipt: keccak256(key),
        rows,
    })
}

impl MarketBatch {
    pub fn rows(&self) -> &[SwapRow] {
        &self.rows
    }

    /// This is a transaction-state decision, not a database transaction itself.
    /// The writer must use exact locked reads and commit these rows, receipt and
    /// checkpoint CAS atomically, publishing success only after commit.
    pub fn reconcile(
        &self,
        expected: Cursor,
        current: Cursor,
        retained: Retained<'_>,
    ) -> Result<Admission, BatchError> {
        if expected.pool != self.pool || expected.block != self.parent || expected.revision < 0 {
            return Err(BatchError::WrongParent);
        }
        let next = Cursor {
            pool: self.pool,
            block: self.block,
            revision: expected
                .revision
                .checked_add(1)
                .ok_or(BatchError::StaleCursor)?,
        };
        if current == expected {
            return match retained {
                Retained::Vacant => Ok(Admission::Commit {
                    expected,
                    next,
                    receipt: self.receipt,
                }),
                Retained::Present { .. } => Err(BatchError::UncommittedTarget),
            };
        }
        if current != next {
            return Err(BatchError::StaleCursor);
        }
        match retained {
            Retained::Vacant | Retained::Present { receipt: None, .. } => {
                Err(BatchError::IncompleteReplay)
            }
            Retained::Present {
                receipt: Some(receipt),
                rows,
            } => {
                if receipt != self.receipt || rows != self.rows.as_slice() {
                    return Err(BatchError::ConflictingReplay);
                }
                Ok(Admission::ExactReplay)
            }
        }
    }
}
