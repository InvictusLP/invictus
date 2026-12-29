//! `POST /v1/me/telegram/link-code`: the one-time code an account sends to the bot to link its chat.
use axum::{extract::State, http::StatusCode, response::Response};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{
    ReadError, address,
    http::Problem,
    settings::Setting,
    store::Param,
    unix_seconds,
    write::{self, Route, Sent, Write},
};

/// Crockford base32 without I, L, O and U: the 32 characters the contract's code is spelled with.
pub(super) const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/// Eight bytes from Postgres's own strong randomness: none of a version 4 uuid's fixed bits is in the first six or the
/// last two of these.
const RANDOM: &str = "
SELECT encode(substring(uuid_send(gen_random_uuid()) FROM 1 FOR 6) || substring(uuid_send(gen_random_uuid()) FROM 1 FOR 2), 'hex')
  AS hex";
const LINKED: &str = "SELECT 1 AS hex FROM users.identities WHERE provider = 'telegram' AND unlinked_at IS NULL LIMIT 1";
/// One row per account: a new code replaces the one before it.
const SAVE: &str = "
INSERT INTO users.telegram_link_codes (principal_id, code_hash, expires_at)
VALUES ($1::text::uuid, $2::bytea, to_timestamp($3::bigint))
ON CONFLICT (principal_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Telegram {
    link_seconds: i64,
}

impl Setting for Telegram {
    const KEY: &str = "api.telegram";
    fn defaults() -> Value {
        json!({"linkSeconds": 600})
    }
    fn is_valid(&self) -> bool {
        (60..=3_600).contains(&self.link_seconds)
    }
}

#[derive(Deserialize)]
struct Random {
    hex: String,
}

/// Five random bits to a character: 32 divides 256, so each is as likely as another.
fn spelled(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|byte| char::from(ALPHABET[usize::from(byte & 31)]))
        .collect()
}

/// Only the code's hash is stored, so it is shown once.
async fn link(state: &super::State, write: &mut Write, (): ()) -> Result<Value, ReadError> {
    if write.first::<Value>(LINKED, Vec::new()).await?.is_some() {
        return Err(Problem::conflict("telegram_linked", "A chat is already linked").into());
    }
    let random: Option<Random> = write.first(RANDOM, Vec::new()).await?;
    let bytes = random
        .and_then(|random| address::bytes(&random.hex))
        .filter(|bytes| bytes.len() == 8)
        .ok_or(ReadError::Unavailable)?;
    let code = spelled(&bytes);
    let expires = unix_seconds()? + state.settings.now().telegram.link_seconds;
    let params = vec![
        write.caller.principal.as_str().into(),
        Param::Bytes(Some(Sha256::digest(&code).to_vec())),
        Param::Integer(expires),
    ];
    write.run(SAVE, params).await?;
    Ok(json!({"code": code, "expiresAt": expires}))
}

pub(super) async fn create_link_code(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "createTelegramLinkCode",
        "post /v1/me/telegram/link-code",
        StatusCode::CREATED,
    );
    write::answer(state, sent, route, |_, _| Ok(()), link).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_is_spelled_with_every_character_alike() {
        let all: Vec<u8> = (0..=255).collect();
        let text = spelled(&all);
        for letter in ALPHABET {
            assert_eq!(text.bytes().filter(|b| b == letter).count(), 8);
        }
        assert!(!text.contains(['I', 'L', 'O', 'U']));
    }
}
