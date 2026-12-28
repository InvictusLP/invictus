use borsh::BorshSerialize;
use solana_pubkey::Pubkey;

#[path = "generated/clmm.rs"]
mod clmm;
#[path = "generated/cpmm.rs"]
mod cpmm;
#[path = "generated/damm.rs"]
mod damm;
#[path = "generated/dlmm.rs"]
mod dlmm;
#[path = "generated/programs.rs"]
mod programs;
#[path = "generated/swap_parameters2.rs"]
mod swap_parameters2;
#[path = "generated/swap_result2.rs"]
mod swap_result2;
mod types {
    pub use crate::{swap_parameters2::SwapParameters2, swap_result2::SwapResult2};
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Variant {
    Dlmm,
    Damm,
    Clmm,
    Cpmm,
}

impl Variant {
    pub const fn program(self) -> Pubkey {
        match self {
            Self::Dlmm => programs::DLMM,
            Self::Damm => programs::DAMM,
            Self::Clmm => programs::CLMM,
            Self::Cpmm => programs::CPMM,
        }
    }

    const fn size(self) -> usize {
        match self {
            Self::Dlmm => programs::DLMM_SIZE,
            Self::Damm => programs::DAMM_SIZE,
            Self::Clmm => programs::CLMM_SIZE,
            Self::Cpmm => programs::CPMM_SIZE,
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum SwapEvent {
    Dlmm(dlmm::Swap2EvtEvent),
    Damm(damm::EvtSwap2Event),
    Clmm(clmm::SwapEventEvent),
    Cpmm(cpmm::SwapEventEvent),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    WrongProgram,
    InvalidEvent,
}

/// Decodes one event attributed to its emitting program. The input starts at the event discriminator.
pub fn decode(variant: Variant, program: Pubkey, data: &[u8]) -> Result<SwapEvent, DecodeError> {
    if program != variant.program() {
        return Err(DecodeError::WrongProgram);
    }
    if data.len() != variant.size() {
        return Err(DecodeError::InvalidEvent);
    }
    let event = match variant {
        Variant::Dlmm => exact(dlmm::Swap2EvtEvent::decode, data).map(SwapEvent::Dlmm),
        Variant::Damm => exact(damm::EvtSwap2Event::decode, data)
            .filter(|event| {
                event.trade_direction <= 1
                    && event.collect_fee_mode <= 2
                    && event.params.swap_mode <= 2
            })
            .map(SwapEvent::Damm),
        Variant::Clmm => exact(clmm::SwapEventEvent::decode, data).map(SwapEvent::Clmm),
        Variant::Cpmm => exact(cpmm::SwapEventEvent::decode, data).map(SwapEvent::Cpmm),
    };
    event.ok_or(DecodeError::InvalidEvent)
}

fn exact<T: BorshSerialize>(decode: impl FnOnce(&[u8]) -> Option<T>, data: &[u8]) -> Option<T> {
    let event = decode(data)?;
    // Carbon's decoder accepts trailing bytes. Re-encoding must match the entire body.
    let body = borsh::to_vec(&event).ok()?;
    (data.get(8..) == Some(body.as_slice())).then_some(event)
}
pub mod swaps;
