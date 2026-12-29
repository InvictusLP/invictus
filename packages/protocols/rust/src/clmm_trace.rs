//! Raydium CLMM observations from archived logs; not an ingestion admission.

use crate::{SwapEvent, Variant, clmm_trace_frames::successful_data, decode};
use base64::{Engine, engine::general_purpose::STANDARD};
use solana_pubkey::Pubkey;

pub use crate::clmm_trace_frames::FrameError;

#[derive(Debug, PartialEq)]
pub struct TraceEvent {
    pub full_log_index: usize,
    pub event: SwapEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraceError {
    Frame(FrameError),
    UnsupportedEvent,
}

fn canonical_program(s: &str) -> bool {
    (32..=44).contains(&s.len()) && s.parse::<Pubkey>().is_ok_and(|k| k.to_string() == s)
}

/// Accepts only attributed generated events in a complete, well-formed trace.
/// A successful empty result means no target event observed in those supplied
/// logs, not chain coverage. This type carries no block hash or finality claim.
pub fn inspect_recorded_trace(
    logs: &[String],
    failed: bool,
) -> Result<Vec<TraceEvent>, TraceError> {
    let program = Variant::Clmm.program();
    let data = successful_data(logs, failed, &program.to_string(), canonical_program)
        .map_err(TraceError::Frame)?;
    data.into_iter()
        .map(|(full_log_index, wire)| {
            if wire.len() > 512 {
                return Err(TraceError::UnsupportedEvent);
            }
            let bytes = STANDARD
                .decode(wire)
                .map_err(|_| TraceError::UnsupportedEvent)?;
            if STANDARD.encode(&bytes) != wire {
                return Err(TraceError::UnsupportedEvent);
            }
            let event =
                decode(Variant::Clmm, program, &bytes).map_err(|_| TraceError::UnsupportedEvent)?;
            Ok(TraceEvent {
                full_log_index,
                event,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveError {
    InvalidLabel,
    Trace(TraceError),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveAdmissionRefusal {
    MissingOrderedFinalizedSlotWitness { reported_slot: u64 },
}

/// A labelled transaction trace, not a transaction's position in a Solana block.
/// The labels have not been authenticated and an empty trace is not slot coverage.
#[derive(Debug, PartialEq)]
pub struct ArchivedTransaction<'a> {
    reported_slot: u64,
    reported_signature: &'a str,
    events: Vec<TraceEvent>,
}

impl<'a> ArchivedTransaction<'a> {
    pub fn reported_label(&self) -> (u64, &'a str) {
        (self.reported_slot, self.reported_signature)
    }

    pub fn observed_events(&self) -> &[TraceEvent] {
        &self.events
    }

    /// An archive conversion cannot produce checkpoint or market-row ordering.
    /// A separate ordered finalized block witness is required even for a quiet trace.
    /// A runtime log offset, a pool ordinal, and a default transaction index are not that witness.
    pub fn into_checkpoint_order(
        self,
    ) -> Result<std::convert::Infallible, ArchiveAdmissionRefusal> {
        Err(
            ArchiveAdmissionRefusal::MissingOrderedFinalizedSlotWitness {
                reported_slot: self.reported_slot,
            },
        )
    }
}

/// Retain the reported archive identity without promoting its labels to block claims.
pub fn inspect_archived_transaction<'a>(
    reported_slot: u64,
    reported_signature: &'a str,
    logs: &[String],
    failed: bool,
) -> Result<ArchivedTransaction<'a>, ArchiveError> {
    let mut signature_bytes = [0; 64];
    if reported_slot == 0
        || !(64..=88).contains(&reported_signature.len())
        || bs58::decode(reported_signature)
            .onto(&mut signature_bytes)
            .ok()
            != Some(signature_bytes.len())
    {
        return Err(ArchiveError::InvalidLabel);
    }
    Ok(ArchivedTransaction {
        reported_slot,
        reported_signature,
        events: inspect_recorded_trace(logs, failed).map_err(ArchiveError::Trace)?,
    })
}
