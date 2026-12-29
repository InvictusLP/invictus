//! Whether a wallet signed a text. Only a key's own signature passes: a contract wallet (EIP-1271) is not asked, and
//! input that is not of these forms is a failed check, never an error.
use alloy_primitives::Signature;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use jsonwebtoken::{Algorithm, DecodingKey, crypto};

use super::address;

/// `vm` is the wallet's stored one and `key` its address bytes. An EVM wallet signs a personal message (EIP-191) and
/// answers 65 bytes as `0x` hex; a Solana wallet signs the text's bytes and answers 64 as base64.
pub(super) fn is_signed(vm: &str, key: &[u8], text: &str, signature: &str) -> bool {
    match vm {
        "evm" => evm(key, text, signature),
        "svm" => solana(key, text, signature),
        _ => false,
    }
}

fn evm(key: &[u8], text: &str, signature: &str) -> bool {
    let Some(bytes) = address::evm(signature, &[65]) else {
        return false;
    };
    let is_odd = match bytes[64] {
        0 | 27 => false,
        1 | 28 => true,
        _ => return false,
    };
    Signature::from_bytes_and_parity(&bytes[..64], is_odd)
        .recover_address_from_msg(text)
        .is_ok_and(|signer| signer.as_slice() == key)
}

fn solana(key: &[u8], text: &str, signature: &str) -> bool {
    let Some(bytes) = STANDARD
        .decode(signature)
        .ok()
        .filter(|bytes| bytes.len() == 64)
    else {
        return false;
    };
    // The JWT crate is what checks Ed25519 here: it takes any message, and no other direct dependency does.
    DecodingKey::from_ed_components(&URL_SAFE_NO_PAD.encode(key))
        .and_then(|key| {
            let signature = URL_SAFE_NO_PAD.encode(bytes);
            crypto::verify(&signature, text.as_bytes(), &key, Algorithm::EdDSA)
        })
        .unwrap_or(false)
}
