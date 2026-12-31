//! Convert complete CLMM transaction traces to ordered raw-unit observations.
//! The caller still owns provenance, coverage, and write admission.
use crate::{
    SwapEvent,
    clmm_trace::{TraceError, inspect_recorded_trace},
};

#[derive(Debug, PartialEq, Eq)]
pub struct Position {
    pub signature: [u8; 64],
    pub transaction_index: i32,
    pub log_index: i32,
    pub event_ordinal: i32,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ObservedDelta {
    pub position: Position,
    pub pool: [u8; 32],
    pub amount0: i128,
    pub amount1: i128,
    pub sqrt_price_x96: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceRefusal {
    InvalidSignature,
    InvalidPosition,
    Trace(TraceError),
    UnsupportedTransferFee,
    InvalidPrice,
}

/// Retains original log positions before pool filtering. Refusal yields no
/// partial set even when earlier observations in the transaction decoded.
pub fn observed_deltas(
    signature_text: &str,
    transaction_index: u32,
    logs: &[String],
    failed: bool,
) -> Result<Vec<ObservedDelta>, SourceRefusal> {
    use SourceRefusal::*;
    let mut signature = [0_u8; 64];
    if !(64..=88).contains(&signature_text.len())
        || bs58::decode(signature_text).onto(&mut signature).ok() != Some(64)
        || signature == [0; 64]
    {
        return Err(InvalidSignature);
    }
    let transaction_index = i32::try_from(transaction_index).map_err(|_| InvalidPosition)?;
    inspect_recorded_trace(logs, failed)
        .map_err(Trace)?
        .into_iter()
        .map(|trace| {
            let SwapEvent::Clmm(event) = trace.event else {
                unreachable!("CLMM trace decoder emits only CLMM events");
            };
            if event.transfer_fee0 != 0 || event.transfer_fee1 != 0 {
                return Err(UnsupportedTransferFee);
            }
            let log_index = i32::try_from(trace.full_log_index).map_err(|_| InvalidPosition)?;
            let event_ordinal = log_index.checked_add(1).ok_or(InvalidPosition)?;
            let (a, b) = (i128::from(event.amount0), i128::from(event.amount1));
            let (amount0, amount1) = if event.zero_for_one { (a, -b) } else { (-a, b) };
            Ok(ObservedDelta {
                position: Position {
                    signature,
                    transaction_index,
                    log_index,
                    event_ordinal,
                },
                pool: event.pool_state.to_bytes(),
                amount0,
                amount1,
                sqrt_price_x96: event
                    .sqrt_price_x64
                    .checked_mul(1 << 32)
                    .ok_or(InvalidPrice)?,
            })
        })
        .collect()
}
