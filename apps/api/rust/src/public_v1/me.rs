//! `GET /v1/me`: the signed-in account, its logins and wallets, and the consents still to accept before the app opens.
use axum::{extract::State, http::HeaderMap, response::Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    document::{List, PublicId},
    settings::Setting,
    store::{Param, Statement, parse},
    unix_seconds, wallets,
};

const PRINCIPAL: &str = "
SELECT public_id AS id, username, extract(epoch FROM created_at)::bigint AS created
FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
const IDENTITIES: &str = "
SELECT provider, subject, extract(epoch FROM linked_at)::bigint AS linked
FROM users.identities WHERE unlinked_at IS NULL ORDER BY linked_at, id LIMIT 10";
const CONSENTS: &str = "
SELECT DISTINCT ON (kind, text_version) kind, text_version AS version, extract(epoch FROM given_at)::bigint AS \"acceptedAt\"
FROM users.consents WHERE withdrawn_at IS NULL ORDER BY kind, text_version, given_at LIMIT 20";
/// Whether each required text is accepted is asked on its own, so it never depends on the bounded list above.
const GIVEN: &str = "
SELECT DISTINCT kind, text_version AS version FROM users.consents
WHERE withdrawn_at IS NULL AND (kind, text_version) IN (SELECT * FROM unnest($1::text[], $2::text[]))";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Terms,
    Risk,
}

/// A text every account must have accepted, at its current version.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Required {
    kind: Kind,
    version: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Account {
    /// Read for its validity only: this router signs nobody in yet.
    #[serde(rename = "open")]
    _open: bool,
    consents: List<Required, 0, 5>,
}

impl Setting for Account {
    const KEY: &str = "api.account";
    fn defaults() -> Value {
        json!({"open": false, "consents": []})
    }
    fn is_valid(&self) -> bool {
        self.consents.0.iter().all(|text| {
            (1..=32).contains(&text.version.len())
                && text
                    .version
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                && text.url.starts_with('/')
                && !text.url.starts_with("//")
        })
    }
}

#[derive(Deserialize)]
struct Principal {
    id: PublicId,
    username: Option<String>,
    created: u64,
}

#[derive(Deserialize)]
struct Identity {
    provider: String,
    subject: String,
    linked: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Accepted {
    kind: String,
    version: String,
    accepted_at: u64,
}

#[derive(Deserialize)]
struct Given {
    kind: Kind,
    version: String,
}

async fn read(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let required = &settings.account.consents.0;
    let kinds = required.iter().map(|text| match text.kind {
        Kind::Terms => "terms".to_owned(),
        Kind::Risk => "risk".to_owned(),
    });
    let versions = required.iter().map(|text| text.version.clone());
    let asked = vec![
        Param::Texts(kinds.collect()),
        Param::Texts(versions.collect()),
    ];
    let statements = [
        Statement::new(PRINCIPAL, Vec::new()),
        Statement::new(IDENTITIES, Vec::new()),
        wallets::stored(10),
        Statement::new(CONSENTS, Vec::new()),
        Statement::new(GIVEN, asked),
    ];
    let [me, identities, wallets, accepted, given] =
        state.store.read_as(&caller, statements).await?;
    let me = parse::<Principal>(&me)?.pop().ok_or(ReadError::Unstated)?;
    let identities: Vec<_> = parse::<Identity>(&identities)?
        .iter()
        .map(|row| {
            // Only a wallet's subject is an address; the others are ids the vendor gave.
            let label: String = if row.provider == "wallet" {
                row.subject.chars().take(80).collect()
            } else {
                String::new()
            };
            json!({"method": row.provider, "label": label, "linkedAt": row.linked})
        })
        .collect();
    let mut accepted: Vec<Accepted> = parse(&accepted)?;
    accepted.retain(|row| matches!(row.kind.as_str(), "terms" | "risk"));
    let given: Vec<Given> = parse(&given)?;
    let missing: Vec<_> = required
        .iter()
        .filter(|text| {
            !given
                .iter()
                .any(|given| given.kind == text.kind && given.version == text.version)
        })
        .collect();
    let wallets = parse::<wallets::Stored>(&wallets)?
        .iter()
        .map(wallets::Stored::wire)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "id": me.id,
        "username": me.username,
        "picture": null,
        "identities": identities,
        "wallets": wallets,
        "consents": accepted,
        "requiredConsents": missing,
        // Not stored: unknown until the linked logins are read from the vendor.
        "mfa": null,
        "createdAt": me.created,
        "asOf": unix_seconds()?,
    }))
}

pub(super) async fn handle(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getMe", || Ok(()), read).await
}
