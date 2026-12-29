//! `POST /v1/me/step-up` and `/v1/me/step-up/{id}`: a one-time challenge bound to one action, answered by the signature
//! of a wallet the account holds with the vendor, for a proof that is spent once within its 60 seconds.
use axum::{extract::State, http::StatusCode, response::Response};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{
    ReadError,
    account::hex,
    address,
    body::{self, Rule, Shape, optional, required},
    document::is_public_id,
    http::Problem,
    path::public_id,
    signature::is_signed,
    store::Param,
    write::{self, Route, Sent, Write, both},
};

/// How long a challenge can be answered, and how long its proof can be spent once it is.
const WINDOW_SECONDS: i64 = 60;
const IMPORT: &str = "import-wallet";
const SEND: &str = "send";

pub(super) const PUBLIC_ID: Shape = Shape::Like(is_public_id, "not a public id");

/// `\S{1,128}` as JavaScript counts and names white space.
fn is_vendor_id(text: &str) -> bool {
    let is_space = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
    (1..=128).contains(&text.encode_utf16().count()) && !text.chars().any(is_space)
}

const START: Shape = Shape::Ruled(
    &Shape::Closed(&[
        required(
            "action",
            Shape::Choice(&[SEND, "export-key", IMPORT, "change-signer"]),
        ),
        optional("operationId", PUBLIC_ID),
        optional(
            "privyWalletId",
            Shape::Like(
                is_vendor_id,
                "Invalid string: must match pattern /^\\S{1,128}$/",
            ),
        ),
    ]),
    &[
        Rule {
            holds: |body| body["action"] != SEND || body.get("operationId").is_some(),
            field: "operationId",
            message: "a send is stepped up for its operation",
        },
        Rule {
            holds: |body| (body["action"] == IMPORT) == body.get("privyWalletId").is_some(),
            field: "privyWalletId",
            message: "an import is stepped up for its wallet, and nothing else names one",
        },
    ],
);
const ANSWER: Shape = Shape::Closed(&[
    required("address", Shape::Text(1, 64)),
    required("signature", Shape::Text(1, 1024)),
]);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Start {
    action: String,
    operation_id: Option<String>,
    privy_wallet_id: Option<String>,
}

#[derive(Deserialize)]
struct Answer {
    address: String,
    signature: String,
}

/// What an import's proof is bound to: its wallet at the vendor, so a proof made for one registers no other.
pub(super) fn import_digest(vendor_id: &str) -> Vec<u8> {
    Sha256::digest(format!("{IMPORT}:{vendor_id}")).to_vec()
}

/// The text to sign. It names the action and what it is for, so the answer to one challenge never serves another.
fn challenge(asked: &Start, nonce: &str) -> String {
    let mut lines = vec![
        "INVICTUS step-up".to_owned(),
        format!("action: {}", asked.action),
    ];
    if let Some(id) = asked.operation_id.as_ref().filter(|_| asked.action == SEND) {
        lines.push(format!("operation: {id}"));
    }
    if let Some(id) = &asked.privy_wallet_id {
        lines.push(format!("wallet: {id}"));
    }
    lines.push(format!("nonce: {nonce}"));
    lines.join("\n")
}

#[derive(Deserialize)]
struct Operation {
    id: String,
    review: Option<String>,
}

#[derive(Deserialize)]
struct Made {
    public_id: String,
    expires: i64,
}

/// A send is bound to its operation and to the review the server built for it; one that is not the caller's, or has no
/// review yet, is refused.
async fn start(_: &super::State, write: &mut Write, asked: Start) -> Result<Value, ReadError> {
    let nonce = hex(&write.random().await?);
    let text = challenge(&asked, &nonce);
    let (operation, digest) = if asked.action == SEND {
        let refused = || Problem::forbidden("step_up_refused", "This action cannot be stepped up");
        let find = "SELECT id, encode(review_hash, 'hex') AS review FROM execution.operations
          WHERE public_id = $1::text";
        let id = asked.operation_id.as_deref().ok_or_else(refused)?;
        let found: Option<Operation> = write.first(find, vec![id.into()]).await?;
        let found = found.ok_or_else(refused)?;
        let review = found.review.as_deref().ok_or_else(refused)?;
        let digest = address::bytes(review).ok_or(ReadError::InvalidOutput)?;
        (Some(found.id), digest)
    } else {
        let digest = match &asked.privy_wallet_id {
            Some(id) => import_digest(id),
            None => Sha256::digest(&text).to_vec(),
        };
        (None, digest)
    };
    let sql = "INSERT INTO users.step_ups (principal_id, action, operation_id, digest, challenge, expires_at)
      VALUES ($1::text::uuid, $2::text, $3::text::uuid, $4::bytea, $5::text, now() + $6::bigint * interval '1 second')
      RETURNING public_id, extract(epoch FROM expires_at)::bigint AS expires";
    let params = vec![
        write.caller.principal.as_str().into(),
        asked.action.as_str().into(),
        Param::Text(operation),
        Param::Bytes(Some(digest)),
        text.as_str().into(),
        Param::Integer(WINDOW_SECONDS),
    ];
    let made: Made = write
        .first(sql, params)
        .await?
        .ok_or(ReadError::Unavailable)?;
    Ok(json!({"challengeId": made.public_id, "challenge": text, "expiresAt": made.expires}))
}

pub(super) async fn start_step_up(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("startStepUp", "post /v1/me/step-up", StatusCode::OK);
    write::answer(
        state,
        sent,
        route,
        |_, sent| body::take(sent, &START),
        start,
    )
    .await
}

#[derive(Deserialize)]
struct Open {
    id: String,
    challenge: String,
    gone: bool,
}

#[derive(Deserialize)]
struct Signer {
    id: String,
}

#[derive(Deserialize)]
struct Verified {
    verified: i64,
}

/// A challenge answered with a wallet that is not one the account holds with the vendor, or with another's signature,
/// stays open.
async fn finish(
    _: &super::State,
    write: &mut Write,
    (id, answer): (String, Answer),
) -> Result<Value, ReadError> {
    let find = "SELECT id, challenge, verified_at IS NOT NULL OR expires_at <= now() AS gone
      FROM users.step_ups WHERE public_id = $1::text FOR UPDATE";
    let step: Option<Open> = write.first(find, vec![id.as_str().into()]).await?;
    let step = step.ok_or_else(|| Problem::not_found("Not found"))?;
    if step.gone {
        let title = "The challenge has expired or was answered";
        return Err(Problem::new(StatusCode::GONE, "step_up_expired", title).into());
    }
    let unknown =
        || Problem::forbidden("wallet_not_allowed", "This wallet cannot answer a step-up");
    let (vm, key) = if answer.address.starts_with("0x") {
        ("evm", address::evm(&answer.address, &[20]))
    } else {
        ("svm", address::account(&answer.address))
    };
    let key = key.ok_or_else(unknown)?;
    // A wallet that signs a step-up is one the vendor holds for the account.
    let find = "SELECT id FROM wallet.wallets
      WHERE vm = $1::text AND address = $2::bytea AND removed_at IS NULL AND kind IN ('embedded', 'imported')";
    let params = vec![vm.into(), Param::Bytes(Some(key.clone()))];
    let signer: Option<Signer> = write.first(find, params).await?;
    let signer = signer.ok_or_else(unknown)?;
    if !is_signed(vm, &key, &step.challenge, &answer.signature) {
        let title = "The signature is not the wallet’s";
        return Err(Problem::forbidden("signature_invalid", title).into());
    }
    let sql = "UPDATE users.step_ups SET verified_at = now(), wallet_id = $2::text::uuid WHERE id = $1::text::uuid
      RETURNING extract(epoch FROM verified_at)::bigint AS verified";
    let params = vec![step.id.as_str().into(), signer.id.as_str().into()];
    let done: Verified = write
        .first(sql, params)
        .await?
        .ok_or(ReadError::Unavailable)?;
    Ok(json!({"stepUpId": id, "validUntil": done.verified + WINDOW_SECONDS}))
}

pub(super) async fn finish_step_up(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("finishStepUp", "post /v1/me/step-up/{id}", StatusCode::OK);
    let parse = |path, sent: Option<&Value>| both(public_id(path), body::take(sent, &ANSWER));
    write::answer(state, sent, route, parse, finish).await
}

/// Spends the proof of an import inside the import's own transaction, so one that fails leaves the proof for the retry.
/// A proof for another action or wallet, an unanswered, a spent and an old one all read the same.
pub(super) async fn spend_import(
    write: &mut Write,
    id: Option<&str>,
    vendor_id: &str,
) -> Result<(), ReadError> {
    let sql = "UPDATE users.step_ups SET used_at = now()
      WHERE public_id = $1::text AND action = $2::text AND verified_at IS NOT NULL AND used_at IS NULL
        AND verified_at > now() - $3::bigint * interval '1 second' AND operation_id IS NULL AND digest = $4::bytea";
    if let Some(id) = id {
        let params = vec![
            id.into(),
            IMPORT.into(),
            Param::Integer(WINDOW_SECONDS),
            Param::Bytes(Some(import_digest(vendor_id))),
        ];
        if write.run(sql, params).await? == 1 {
            return Ok(());
        }
    }
    Err(Problem::forbidden("step_up_required", "A step-up is needed for this").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_challenge_names_only_what_its_action_is_for() {
        let asked = |action: &str, operation: Option<&str>, wallet: Option<&str>| Start {
            action: action.to_owned(),
            operation_id: operation.map(str::to_owned),
            privy_wallet_id: wallet.map(str::to_owned),
        };
        assert_eq!(
            challenge(&asked("send", Some("op-000001"), None), "ab"),
            "INVICTUS step-up\naction: send\noperation: op-000001\nnonce: ab"
        );
        assert_eq!(
            challenge(&asked("import-wallet", Some("op-000001"), Some("pw")), "ab"),
            "INVICTUS step-up\naction: import-wallet\nwallet: pw\nnonce: ab"
        );
        assert_ne!(import_digest("a"), import_digest("b"));
    }

    #[test]
    fn a_vendor_id_cannot_add_a_line_to_the_text() {
        assert!(is_vendor_id("pw-1") && is_vendor_id(&"é".repeat(128)));
        for bad in ["", "a b", "a\nb", "a\u{a0}", "a\u{2028}", "\u{feff}"] {
            assert!(!is_vendor_id(bad), "{bad:?}");
        }
        assert!(!is_vendor_id(&"😀".repeat(65)));
    }
}
