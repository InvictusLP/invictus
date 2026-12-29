//! `GET /v1/me`: the signed-in account, its logins and wallets, and the consents still to accept before the app opens.
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller},
    body::{self, Shape, required},
    document::{List, PublicId},
    http::Problem,
    settings::Setting,
    store::{Param, Statement, parse},
    unix_seconds, wallets,
    write::{self, Route, Sent, Write},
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

impl Kind {
    const fn name(self) -> &'static str {
        match self {
            Self::Terms => "terms",
            Self::Risk => "risk",
        }
    }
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

/// What an account is read with; `wire` reads the rows in the same order.
fn statements(required: &[Required]) -> [Statement; 5] {
    let kinds = required.iter().map(|text| text.kind.name().to_owned());
    let versions = required.iter().map(|text| text.version.clone());
    let asked = vec![
        Param::Texts(kinds.collect()),
        Param::Texts(versions.collect()),
    ];
    [
        Statement::new(PRINCIPAL, Vec::new()),
        Statement::new(IDENTITIES, Vec::new()),
        wallets::stored(10),
        Statement::new(CONSENTS, Vec::new()),
        Statement::new(GIVEN, asked),
    ]
}

fn wire(required: &[Required], rows: [Vec<String>; 5]) -> Result<Value, ReadError> {
    let [me, identities, wallets, accepted, given] = rows;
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

async fn read(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let required = &settings.account.consents.0;
    let rows = state.store.read_as(&caller, statements(required)).await?;
    wire(required, rows)
}

pub(super) async fn handle(State(state): State<super::State>, headers: HeaderMap) -> Response {
    account::answer(state, &headers, "getMe", || Ok(()), read).await
}

const CONSENT: Shape = Shape::Closed(&[
    required("kind", Shape::Choice(&["terms", "risk"])),
    required("version", Shape::Text(1, 32)),
]);
/// A repeat of a live acceptance writes nothing, one after a withdrawal writes a new row.
const ACCEPT: &str = "
INSERT INTO users.consents (principal_id, kind, text_version)
SELECT p.id, $1::text, $2::text FROM users.principals p
WHERE p.id = nullif(current_setting('app.principal_id', true), '')::uuid
ON CONFLICT (principal_id, kind, text_version) WHERE withdrawn_at IS NULL DO NOTHING";

#[derive(Deserialize)]
struct Consent {
    kind: Kind,
    version: String,
}

/// Records that one of the texts required now was accepted, and answers the account.
async fn accept(
    state: &super::State,
    write: &mut Write,
    given: Consent,
) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let required = &settings.account.consents.0;
    let is_current = |text: &Required| text.kind == given.kind && text.version == given.version;
    if !required.iter().any(is_current) {
        let title = "That is not a current version of the text";
        return Err(Problem::refused("unknown_consent", title).into());
    }
    let kind = given.kind.name();
    let params = vec![kind.into(), given.version.as_str().into()];
    if write.run(ACCEPT, params).await? > 0 {
        let details = json!({"version": given.version});
        write.audit("consent_accept", Some(kind), details).await?;
    }
    written(state, write).await
}

/// The account as the write that changed it sees it.
pub(super) async fn written(state: &super::State, write: &mut Write) -> Result<Value, ReadError> {
    let settings = state.settings.now();
    let required = &settings.account.consents.0;
    let mut rows = [const { Vec::new() }; 5];
    for (statement, rows) in statements(required).into_iter().zip(&mut rows) {
        *rows = write.rows(statement).await?;
    }
    wire(required, rows)
}

pub(super) async fn accept_consent(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("acceptConsent", "post /v1/me/consents", StatusCode::OK);
    write::answer(
        state,
        sent,
        route,
        |_, sent| body::take(sent, &CONSENT),
        accept,
    )
    .await
}
