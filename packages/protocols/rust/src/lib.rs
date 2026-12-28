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
pub mod meteora {
    pub mod damm;
    pub mod dlmm;
}
pub mod raydium {
    pub mod clmm;
    pub mod cpmm;
}
