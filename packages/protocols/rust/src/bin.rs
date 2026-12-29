use crate::{Int, Ratio, Result, pow2};
/// Fixed point exponentiation, O(log |id|). Start below one so every
/// intermediate product fits the double-width unsigned word.
pub(crate) fn price(exp: i32, step: u16, width: usize) -> Result<Int> {
    if step == 0 {
        return Err("Bin step out of range");
    }
    let mut bits = exp.unsigned_abs();
    if bits >= 1 << if width == 64 { 19 } else { 20 } {
        return Err("Bin id is outside the range the contract can price");
    }
    let mut result = pow2(width);
    let max = pow2(width * 2) - 1u8;
    let mut square = &max / (&result + &result * step / 10_000u32);
    while bits != 0 {
        if bits & 1 != 0 {
            result = (result * &square) >> width
        }
        square = (&square * &square) >> width;
        bits >>= 1;
    }
    if result == Int::ZERO {
        return Err("Bin price underflows");
    }
    Ok(if exp > 0 { max / result } else { result })
}
pub fn bin_price_x128(id: u32, step: u16) -> Result<Int> {
    if id > 0xffffff {
        return Err("Bin id out of range");
    }
    price(id as i32 - (1 << 23), step, 128)
}
pub fn bin_price(id: u32, step: u16, a: u8, b: u8) -> Result<Ratio> {
    Ratio::scaled(bin_price_x128(id, step)?, pow2(128), a, b)
}
/// Low half (X), high half (Y).
pub fn unpack_amounts(word: [u8; 32]) -> (u128, u128) {
    let high = std::array::from_fn(|i| word[i]);
    let low = std::array::from_fn(|i| word[i + 16]);
    (u128::from_be_bytes(low), u128::from_be_bytes(high))
}
