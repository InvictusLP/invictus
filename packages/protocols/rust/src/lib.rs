use borsh::BorshSerialize;
use solana_pubkey::Pubkey;

pub mod clmm_source;
pub mod clmm_trace;
mod clmm_trace_frames;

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
        Variant::Clmm => exact(clmm::SwapEventEvent::decode, data)
            .filter(|event| {
                // Raydium CLMM tick_math.rs bounds; independent conservative ranges,
                // not a proof that price and tick describe a valid swap execution.
                const MAX_TICK: i32 = 443_636;
                const MIN_SQRT_PRICE_X64: u128 = 4_295_048_016;
                const MAX_SQRT_PRICE_X64: u128 = 79_226_673_521_066_979_257_578_248_091;
                (-MAX_TICK..=MAX_TICK).contains(&event.tick)
                    && (MIN_SQRT_PRICE_X64..=MAX_SQRT_PRICE_X64).contains(&event.sqrt_price_x64)
            })
            .map(SwapEvent::Clmm),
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
