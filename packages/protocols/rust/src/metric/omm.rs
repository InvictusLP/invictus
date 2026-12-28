pub static FACTORY: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/metric/abi/factory.json"));
pub static POOL: crate::evm::Contract =
    crate::evm::Contract::new(include_str!("../../../src/metric/abi/pool.json"));
use crate::{Result, bin::unpack_amounts};
pub fn unpack_uint128_pair(word: [u8; 32]) -> (u128, u128) {
    let (low, high) = unpack_amounts(word);
    (high, low)
}
pub fn unpack_int128_pair(word: [u8; 32]) -> (i128, i128) {
    let (hi, lo) = unpack_uint128_pair(word);
    (hi as i128, lo as i128)
}
pub fn unpack_swap_details(word: [u8; 32]) -> Result<(u128, i16, bool)> {
    let (hi, lo) = unpack_uint128_pair(word);
    if hi != 0 || lo >> 121 != 0 {
        return Err("Unused bits of the swap details are set");
    }
    Ok((lo & ((1 << 104) - 1), (lo >> 104) as i16, lo >> 120 != 0))
}
