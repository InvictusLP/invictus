//! Fixed layouts from the programs recorded under the sibling TypeScript sources.
//! Check the exact envelope before reading any field. Offsets are layout constants.
use crate::Result;
pub fn base58(bytes: &[u8]) -> String {
    bs58::encode(bytes).into_string()
}
pub fn from_base58(text: &str) -> Option<Vec<u8>> {
    bs58::decode(text).into_vec().ok()
}
pub(crate) const BAD: &str = "malformed-data";
#[derive(Clone, Copy)]
pub struct Account<'a> {
    pub owner: &'a str,
    pub data: &'a [u8],
}
pub(crate) struct Layout<'a>(pub &'a [u8]);
impl<'a> Account<'a> {
    pub(crate) fn check(self, program: &str, tag: [u8; 8], size: usize) -> Result<Layout<'a>> {
        if self.owner != program {
            return Err("wrong-owner");
        }
        if !self.data.starts_with(&tag) {
            return Err("unknown-account");
        }
        if self.data.len() != size {
            return Err(BAD);
        }
        Ok(Layout(self.data))
    }
}
impl<'a> Layout<'a> {
    pub fn event(data: &'a [u8], tag: [u8; 8], size: usize) -> Result<Self> {
        if !data.starts_with(&tag) {
            return Err("unknown-event");
        }
        if data.len() != size {
            return Err(BAD);
        }
        Ok(Self(data))
    }
    pub fn bytes<const N: usize>(&self, i: usize) -> [u8; N] {
        std::array::from_fn(|j| self.0[i + j])
    }
    pub fn key(&self, i: usize) -> String {
        base58(&self.0[i..i + 32])
    }
    pub fn flag(&self, i: usize) -> Result<bool> {
        match self.0[i] {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(BAD),
        }
    }
    pub fn u16(&self, i: usize) -> u16 {
        u16::from_le_bytes(self.bytes(i))
    }
    pub fn u32(&self, i: usize) -> u32 {
        u32::from_le_bytes(self.bytes(i))
    }
    pub fn i32(&self, i: usize) -> i32 {
        i32::from_le_bytes(self.bytes(i))
    }
    pub fn u64(&self, i: usize) -> u64 {
        u64::from_le_bytes(self.bytes(i))
    }
    pub fn i64(&self, i: usize) -> i64 {
        i64::from_le_bytes(self.bytes(i))
    }
    pub fn u128(&self, i: usize) -> u128 {
        u128::from_le_bytes(self.bytes(i))
    }
    pub fn bitmap(&self, i: usize) -> [u64; 16] {
        std::array::from_fn(|j| self.u64(i + 8 * j))
    }
}
/// Scan the 1024 central bits and the two fixed extension banks. Negative
/// rows reverse bit order on Meteora, but preserve it on Raydium.
pub(crate) fn indexes(
    bitmap: &[u64; 16],
    extension: Option<Layout<'_>>,
    key: &str,
    reverse: bool,
) -> Result<Vec<i32>> {
    let mut out = Vec::new();
    for i in 0..1024 {
        if bitmap[i / 64] & (1 << (i % 64)) != 0 {
            out.push(i as i32 - 512)
        }
    }
    if let Some(d) = extension {
        if d.key(8) != key {
            return Err(BAD);
        }
        let rows = (d.0.len() - 40) / 128;
        for (i, row) in d.0[40..].chunks_exact(64).enumerate() {
            for bit in 0..512 {
                if row[bit / 8] & (1 << (bit % 8)) == 0 {
                    continue;
                }
                let base = ((i % rows + 1) * 512) as i32;
                let b = bit as i32;
                out.push(if i < rows {
                    base + b
                } else if reverse {
                    -base - b - 1
                } else {
                    -base - 512 + b
                });
            }
        }
    }
    out.sort_unstable();
    Ok(out)
}
