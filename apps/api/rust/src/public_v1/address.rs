//! A token, pool or hook reference as its chain writes it: `0x` hex on EVM, base58 on Solana. Rows carry it as hex.
use super::ReadError;

/// The bytes of hex text.
pub(super) fn bytes(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

/// The stored reference as text. One whose length no reference of the chain has is a defect of the row.
pub(super) fn text(chain: &str, hex: &str) -> Result<String, ReadError> {
    let bytes = bytes(hex).ok_or(ReadError::InvalidOutput)?;
    match (chain == "solana", bytes.len()) {
        (true, 32) => Ok(bs58::encode(bytes).into_string()),
        (false, 20 | 32) => Ok(format!("0x{}", hex.to_ascii_lowercase())),
        _ => Err(ReadError::InvalidOutput),
    }
}

/// A stored transaction as its chain writes it: a 64-byte signature in base58 on Solana, a 32-byte hash on EVM.
pub(super) fn transaction(chain: &str, hex: &str) -> Result<String, ReadError> {
    let bytes = bytes(hex).ok_or(ReadError::InvalidOutput)?;
    match (chain == "solana", bytes.len()) {
        (true, 64) => Ok(bs58::encode(bytes).into_string()),
        (false, 32) => Ok(format!("0x{}", hex.to_ascii_lowercase())),
        _ => Err(ReadError::InvalidOutput),
    }
}

/// The 32 bytes of a base58 Solana account, or `None` for text that is not one.
pub(super) fn account(text: &str) -> Option<Vec<u8>> {
    // 32 bytes are at most 44 characters; longer text is not decoded at all.
    (text.len() <= 44)
        .then(|| bs58::decode(text).into_vec().ok())
        .flatten()
        .filter(|bytes| bytes.len() == 32)
}

/// The bytes a `0x` reference names, when it has one of `lengths`.
pub(super) fn evm(text: &str, lengths: &[usize]) -> Option<Vec<u8>> {
    bytes(text.strip_prefix("0x")?).filter(|bytes| lengths.contains(&bytes.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reference_round_trips_on_its_own_chain_only() {
        let evm_hex = "aB".repeat(20);
        assert_eq!(
            evm(&format!("0x{evm_hex}"), &[20]).map(|b| b.len()),
            Some(20)
        );
        assert_eq!(
            text("base", &evm_hex),
            Ok(format!("0x{}", evm_hex.to_lowercase()))
        );
        assert_eq!(evm(&evm_hex, &[20]), None);
        assert_eq!(evm(&format!("0x{evm_hex}"), &[32]), None);
        assert_eq!(text("solana", &evm_hex), Err(ReadError::InvalidOutput));
        let mint = text("solana", &"ab".repeat(32)).unwrap();
        assert_eq!(account(&mint), Some(vec![0xab; 32]));
        assert_eq!(account("0O"), None);
        assert_eq!(account(&"1".repeat(45)), None);
    }
}
