//! `POST /v1/me/identities`: the account's linked logins, read again from the vendor after a link or an unlink.
use axum::{extract::State, http::StatusCode, response::Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    body::{self, Shape, required},
    http::Problem,
    me,
    vendor::{TokenRefusal, VendorLogin},
    write::{self, Route, Sent, Write},
};

const SYNC: Shape = Shape::Closed(&[required("privyToken", Shape::Text(1, 4096))]);
/// Telegram links are written by the bot's own flow and are not the vendor's to change.
const LIVE: &str = "
SELECT id, provider, subject FROM users.identities
WHERE unlinked_at IS NULL AND provider IN ('google', 'wallet') ORDER BY id LIMIT 200";
const LINK: &str = "
INSERT INTO users.identities (principal_id, provider, subject) VALUES ($1::text::uuid, $2::text, $3::text)";
const UNLINK: &str = "
UPDATE users.identities SET unlinked_at = now() WHERE id = $1::text::uuid AND unlinked_at IS NULL";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sync {
    privy_token: String,
}

#[derive(Deserialize)]
struct Held {
    id: String,
    provider: String,
    subject: String,
}

impl Held {
    fn is(&self, login: &VendorLogin) -> bool {
        self.provider == login.provider.name() && self.subject == login.subject
    }
}

/// What the vendor lists for the account's own user, once a fresh token proves the caller is that user.
async fn ask(
    state: &super::State,
    asked: &Sync,
    user: Option<String>,
) -> Result<Vec<VendorLogin>, ReadError> {
    let away = || {
        let title = "Linked logins cannot be read now";
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "identities_unavailable",
            title,
        )
        .retry_after(30)
    };
    let vendor = state.accounts.as_ref().map(|accounts| &accounts.vendor);
    let (Some(tokens), Some(logins)) = (
        vendor.and_then(|vendor| vendor.tokens.as_ref()),
        vendor.and_then(|vendor| vendor.logins.as_ref()),
    ) else {
        return Err(away().into());
    };
    let holder = tokens
        .user(&asked.privy_token)
        .await
        .map_err(|refusal| match refusal {
            TokenRefusal::KeysAway => away(),
            TokenRefusal::Invalid => Problem::new(
                StatusCode::UNAUTHORIZED,
                "invalid_token",
                "The token was refused",
            ),
        })?;
    let user = user.filter(|user| *user == holder).ok_or_else(|| {
        Problem::forbidden("token_not_account", "The token is not this account’s")
    })?;
    Ok(logins.of(&user).await.map_err(|_| away())?)
}

/// Unlinks what the vendor no longer lists and links what is new. Running it again changes nothing.
async fn sync(
    state: &super::State,
    write: &mut Write,
    _: Sync,
    listed: Vec<VendorLogin>,
) -> Result<Value, ReadError> {
    let held: Vec<Held> = write.all(LIVE, Vec::new()).await?;
    for row in held
        .iter()
        .filter(|row| !listed.iter().any(|login| row.is(login)))
    {
        write.run(UNLINK, vec![row.id.as_str().into()]).await?;
        let details = json!({"provider": row.provider});
        write.audit("identity_unlink", None, details).await?;
    }
    for login in listed
        .iter()
        .filter(|login| !held.iter().any(|row| row.is(login)))
    {
        let provider = login.provider.name();
        let params = vec![
            write.caller.principal.as_str().into(),
            provider.into(),
            login.subject.as_str().into(),
        ];
        let taken =
            || Problem::conflict("identity_taken", "This login is linked to another account");
        write.take(LINK, params, taken).await?;
        write
            .audit("identity_link", None, json!({"provider": provider}))
            .await?;
    }
    me::written(state, write).await
}

pub(super) async fn sync_identities(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("syncIdentities", "post /v1/me/identities", StatusCode::OK);
    let parse = |_, sent: Option<&Value>| body::take(sent, &SYNC);
    let user = async |write: &mut Write, _: &Sync| write.vendor_user().await;
    write::answer_after(state, sent, route, parse, user, ask, sync).await
}
