//! Pure protocol math and decoders. Amounts are base units, prices are exact.
pub use num_bigint::BigInt as Int;
pub type Result<T> = std::result::Result<T, &'static str>;

pub mod bin;
pub mod product;
pub mod tick;

use num_integer::Integer;

fn div(a: Int, b: Int, up: bool) -> Int {
    if up { a.div_ceil(&b) } else { a / b }
}
fn pow2(n: usize) -> Int {
    Int::from(1) << n
}
fn ten(n: u8) -> Int {
    Int::from(10).pow(n.into())
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ratio {
    pub numerator: Int,
    pub denominator: Int,
}
impl Ratio {
    pub fn scaled(n: Int, d: Int, a: u8, b: u8) -> Result<Self> {
        if a > 77 || b > 77 {
            return Err("Invalid token decimals");
        }
        if n <= Int::ZERO || d <= Int::ZERO {
            return Err("Price must be positive");
        }
        let (n, d) = (n * ten(a), d * ten(b));
        let g = n.gcd(&d);
        Ok(Self {
            numerator: n / &g,
            denominator: d / g,
        })
    }
}
pub mod evm;
pub mod uniswap {
    pub mod v2;
    pub mod v3;
    pub mod v4;
}
pub mod aerodrome {
    pub mod slipstream;
    pub mod v2;
}
pub mod metric {
    pub mod omm;
}
pub mod pancake {
    pub mod infinity_bin;
    pub mod infinity_cl;
    pub mod v3;
}
pub mod ramses {
    pub mod dlmm;
    pub mod v2;
    pub mod v3;
}
pub mod solana;
pub mod pump {
    pub mod amm;
    pub mod layouts;
}
pub mod meteora {
    pub mod damm;
    pub mod dlmm;
}
pub mod raydium {
    pub mod clmm;
    pub mod cpmm;
}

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Variant {
    Dlmm,
    Damm,
    Clmm,
    Cpmm,
    PumpSwap,
}

impl Variant {
    pub const fn program(self) -> Pubkey {
        match self {
            Self::Dlmm => programs::DLMM,
            Self::Damm => programs::DAMM,
            Self::Clmm => programs::CLMM,
            Self::Cpmm => programs::CPMM,
            Self::PumpSwap => pump::layouts::PROGRAM,
        }
    }

    pub const fn fixed_size(self) -> Option<usize> {
        Some(match self {
            Self::Dlmm => programs::DLMM_SIZE,
            Self::Damm => programs::DAMM_SIZE,
            Self::Clmm => programs::CLMM_SIZE,
            Self::Cpmm => programs::CPMM_SIZE,
            Self::PumpSwap => return None,
        })
    }
}

#[derive(Debug, PartialEq)]
pub enum SwapEvent {
    Dlmm(dlmm::Swap2EvtEvent),
    Damm(damm::EvtSwap2Event),
    Clmm(clmm::SwapEventEvent),
    Cpmm(cpmm::SwapEventEvent),
    PumpSwap(pump::amm::Trade),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    WrongProgram,
    InvalidEvent,
}

/// Decodes one event attributed to its emitting program. The input starts at the event discriminator.
pub fn decode(
    variant: Variant,
    program: Pubkey,
    data: &[u8],
) -> std::result::Result<SwapEvent, DecodeError> {
    if program != variant.program() {
        return Err(DecodeError::WrongProgram);
    }
    if variant.fixed_size().is_some_and(|n| data.len() != n) {
        return Err(DecodeError::InvalidEvent);
    }
    let event = match variant {
        Variant::PumpSwap => match pump::amm::event(data) {
            Ok(pump::amm::Event::Trade(t)) => Some(SwapEvent::PumpSwap(t)),
            _ => None,
        },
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
                use raydium::clmm::{MAX_SQRT_PRICE_X64, MAX_TICK, MIN_SQRT_PRICE_X64, MIN_TICK};
                (MIN_TICK..=MAX_TICK).contains(&event.tick)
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
