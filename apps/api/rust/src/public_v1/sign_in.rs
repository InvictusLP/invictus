//! `POST /v1/session`: a vendor's token for a session of this api. Every step fails closed: no challenge or token that
//! can be checked, no session. The account, its session and the use of an invitation are one transaction, so a refusal
//! leaves nothing but its audit record.
//!
//! No `Idempotency-Key` is held, though its form is checked: a repeat could not be given the cookie, which is stored
//! nowhere. (TypeScript holds one when the request came with a live session, and answers a repeat without its cookie.)
use std::net::IpAddr;

use axum::{
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rustls::crypto::aws_lc_rs;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{
    REQUEST_LIMIT, ReadError,
    account::{self, Accounts, Caller},
    address,
    body::{self, Shape, optional, required},
    http::{JSON, Problem},
    me,
    session::{REFUSED, Verdict},
    store::Param,
    vendor::TokenRefusal,
    write::{Route, Sent, VENDOR_LIMIT, Write, within},
};

const REQUEST: Shape = Shape::Closed(&[
    required("privyToken", Shape::Text(1, 4096)),
    required("turnstileToken", Shape::Text(1, 2048)),
    optional("inviteCode", Shape::Text(1, 64)),
]);

/// Makes the account when the vendor's user has none, and scopes the rest of the transaction to it.
const OPEN: &str = "
SELECT principal_id AS id FROM users.open_session($1::text, decode($2::text, 'hex'), $3::text, NULL)";
/// An account this transaction made has its `now()`.
const IS_NEW: &str = "
SELECT created_at = now() AS holds FROM users.principals WHERE id = $1::text::uuid";
const WALLETS: &str = "
SELECT id, vm, encode(address, 'hex') AS address FROM wallet.wallets
WHERE removed_at IS NULL AND ($1::text IS NULL OR id > $1::text::uuid) ORDER BY id LIMIT 1000";
/// A page of `WALLETS`; a watch list has no bound of its own.
const PAGE: usize = 1000;
const RULES: &str = "
SELECT DISTINCT effect FROM users.access_rules
WHERE revoked_at IS NULL AND (subject_kind, subject) IN (SELECT * FROM unnest($1::text[], $2::text[]))";
const INVITED: &str = "
SELECT EXISTS (SELECT 1 FROM users.invitations WHERE used_by = $1::text::uuid) AS holds";
const USE_INVITATION: &str = "
UPDATE users.invitations SET used_by = $1::text::uuid, used_at = now()
WHERE code_hash = $2::bytea AND used_by IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())";
/// Finds whose a session is and scopes the rest of the transaction to that account.
const RESUME: &str = "
SELECT principal_id AS id FROM users.resume_session(decode($1::text, 'hex'))";
const END: &str = "
UPDATE users.sessions SET revoked_at = now() WHERE token_hash = decode($1::text, 'hex') AND revoked_at IS NULL";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    privy_token: String,
    turnstile_token: String,
    invite_code: Option<String>,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
struct Holds {
    holds: bool,
}

#[derive(Deserialize)]
struct Wallet {
    id: String,
    vm: String,
    address: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Effect {
    Allow,
    Ban,
}

#[derive(Deserialize)]
struct Rule {
    effect: Effect,
}

/// Why an account the vendor vouches for is not let in.
#[derive(Clone, Copy)]
enum Refusal {
    Account,
    Uninvited,
}

impl Refusal {
    const fn code(self) -> &'static str {
        match self {
            Self::Account => "account_unavailable",
            Self::Uninvited => "invite_required",
        }
    }

    const fn problem(self) -> Problem {
        let title = match self {
            Self::Account => "This account cannot sign in",
            Self::Uninvited => "An invitation is needed to sign in",
        };
        Problem::forbidden(self.code(), title)
    }
}

/// A sign-in whose challenge and token held.
struct Proven {
    user: String,
    device: String,
    invite_code: Option<String>,
    client: IpAddr,
    /// The session the request came with, which ends with this sign-in.
    carried: Option<Caller>,
}

fn away() -> Problem {
    let title = "Sign-in is not available";
    Problem::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "sign_in_unavailable",
        title,
    )
    .retry_after(30)
}

/// The vendor's user, once the challenge was passed.
async fn prove(accounts: &Accounts, asked: &Asked, client: IpAddr) -> Result<String, Problem> {
    let (Some(challenges), Some(tokens)) = (&accounts.challenges, &accounts.vendor.tokens) else {
        return Err(away());
    };
    let is_passed = challenges.passed(&asked.turnstile_token, client).await;
    if !is_passed.map_err(|_| away())? {
        let title = "The challenge was not passed";
        return Err(Problem::forbidden("challenge_failed", title));
    }
    let user = tokens.user(&asked.privy_token).await;
    user.map_err(|refusal| match refusal {
        TokenRefusal::KeysAway => away(),
        TokenRefusal::Invalid => Problem::new(
            StatusCode::UNAUTHORIZED,
            "invalid_token",
            "The sign-in token was refused",
        ),
    })
}

/// A short label for a list of sessions, like `Firefox on Linux`; never the header itself.
fn device(headers: &HeaderMap) -> String {
    const BROWSERS: [(&[&str], &str); 5] = [
        (&["Edg/"], "Edge"),
        (&["OPR/", "Opera"], "Opera"),
        (&["Firefox/"], "Firefox"),
        (&["Chrome/", "CriOS/"], "Chrome"),
        (&["Safari/"], "Safari"),
    ];
    const SYSTEMS: [(&[&str], &str); 5] = [
        (&["Android"], "Android"),
        (&["iPhone", "iPad", "iOS"], "iOS"),
        (&["Windows"], "Windows"),
        (&["Mac OS X", "Macintosh"], "macOS"),
        (&["Linux", "X11"], "Linux"),
    ];
    let agent = headers
        .get(header::USER_AGENT)
        .map_or(&[][..], |agent| agent.as_bytes());
    let agent = String::from_utf8_lossy(&agent[..agent.len().min(512)]);
    let named = |names: &[(&[&str], &'static str)]| {
        let mut names = names.iter();
        names
            .find(|(marks, _)| marks.iter().any(|mark| agent.contains(mark)))
            .map(|(_, name)| *name)
    };
    match (named(&BROWSERS), named(&SYSTEMS)) {
        (Some(browser), Some(system)) => format!("{browser} on {system}"),
        (Some(one), None) | (None, Some(one)) => one.to_owned(),
        (None, None) => "Unknown device".to_owned(),
    }
}

/// Whether an access rule lets the account in or keeps it out, by its id, its vendor's user and each of its wallets. A
/// ban wins.
async fn ruled(
    write: &mut Write,
    principal: &str,
    user: &str,
) -> Result<Option<Effect>, ReadError> {
    let mut kinds = vec!["principal".to_owned(), "identity".to_owned()];
    let mut subjects = vec![principal.to_owned(), user.to_owned()];
    let mut after = None;
    let mut ruled = None;
    loop {
        let wallets: Vec<Wallet> = write.all(WALLETS, vec![Param::Text(after)]).await?;
        for wallet in &wallets {
            let chain = if wallet.vm == "svm" { "solana" } else { "evm" };
            kinds.push("address".to_owned());
            subjects.push(address::text(chain, &wallet.address)?);
        }
        let params = vec![
            Param::Texts(std::mem::take(&mut kinds)),
            Param::Texts(std::mem::take(&mut subjects)),
        ];
        for rule in write.all::<Rule>(RULES, params).await? {
            if rule.effect == Effect::Ban {
                return Ok(Some(Effect::Ban));
            }
            ruled = Some(Effect::Allow);
        }
        if wallets.len() < PAGE {
            return Ok(ruled);
        }
        after = wallets.into_iter().next_back().map(|last| last.id);
    }
}

/// Whether the account may hold a session, now that its transaction made one.
async fn admit(
    write: &mut Write,
    proven: &Proven,
    is_open: bool,
) -> Result<Result<(), Refusal>, ReadError> {
    let principal = write.caller.principal.clone();
    let of_it = || vec![principal.as_str().into()];
    let verdict: Option<Verdict> = write.first(REFUSED, of_it()).await?;
    if verdict.ok_or(ReadError::Unavailable)?.refused {
        return Ok(Err(Refusal::Account));
    }
    match ruled(write, &principal, &proven.user).await? {
        Some(Effect::Ban) => return Ok(Err(Refusal::Account)),
        Some(Effect::Allow) => return Ok(Ok(())),
        None if is_open => return Ok(Ok(())),
        None => {}
    }
    let invited: Option<Holds> = write.first(INVITED, of_it()).await?;
    if invited.is_some_and(|invited| invited.holds) {
        return Ok(Ok(()));
    }
    if let Some(code) = &proven.invite_code {
        let code = Param::Bytes(Some(Sha256::digest(code).to_vec()));
        let params = vec![principal.as_str().into(), code];
        if write.run(USE_INVITATION, params).await? == 1 {
            return Ok(Ok(()));
        }
    }
    Ok(Err(Refusal::Uninvited))
}

/// Opens a session under `token_hash` and gives the account, or refuses and leaves only the record of it.
async fn open(
    state: &super::State,
    accounts: &Accounts,
    proven: Proven,
    token_hash: String,
) -> Result<Value, Problem> {
    let nobody = |token_hash| Caller {
        principal: String::new(),
        token_hash,
        telegram_subject: None,
    };
    let caller = nobody(token_hash.clone());
    let mut write = Write::begin(&accounts.writer, caller, Some(proven.client)).await?;
    let params = vec![
        proven.user.as_str().into(),
        token_hash.as_str().into(),
        proven.device.as_str().into(),
    ];
    let opened: Option<Id> = write.first(OPEN, params).await?;
    write.caller.principal = opened.ok_or(ReadError::Unavailable)?.id;
    let principal = write.caller.principal.clone();
    let is_new: Option<Holds> = write.first(IS_NEW, vec![principal.as_str().into()]).await?;
    let is_new = is_new.ok_or(ReadError::Unavailable)?.holds;
    let is_open = state.settings.now().account.open;
    if let Err(refusal) = admit(&mut write, &proven, is_open).await? {
        write.rollback().await?;
        let mut caller = nobody(token_hash);
        // An account made by what was rolled back is no one to name.
        if !is_new {
            caller.principal = principal;
        }
        // The refusal stands whether or not it could be recorded.
        let _ = record(accounts, caller, proven.client, refusal).await;
        return Err(refusal.problem());
    }
    let account = me::written(state, &mut write).await?;
    if let Some(carried) = &proven.carried {
        let hash = || vec![carried.token_hash.as_str().into()];
        // It may be another account's, whose rows only that account's scope reaches.
        if let Some(owner) = write.first::<Id>(RESUME, hash()).await? {
            write.run(END, hash()).await?;
            write.scope(&principal).await?;
            write
                .audit("session_revoke", Some(&owner.id), json!({}))
                .await?;
        }
    }
    let details = json!({"method": "privy"});
    write.audit("sign_in", None, details).await?;
    write.commit().await?;
    Ok(account)
}

async fn record(
    accounts: &Accounts,
    caller: Caller,
    client: IpAddr,
    refusal: Refusal,
) -> Result<(), ReadError> {
    let mut write = Write::begin(&accounts.writer, caller, Some(client)).await?;
    let details = json!({"reason": refusal.code()});
    write.audit("sign_in_refused", None, details).await?;
    write.commit().await
}

/// 32 random bytes as the cookie holds them. Only their hash is stored.
fn token() -> Result<String, ReadError> {
    let mut bytes = [0; 32];
    aws_lc_rs::default_provider()
        .secure_random
        .fill(&mut bytes)
        .map_err(|_| ReadError::Unavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

async fn answer(
    state: &super::State,
    accounts: &Accounts,
    sent: Sent,
) -> Result<Response, Problem> {
    let route = Route::new("createSession", "post /v1/session", StatusCode::CREATED);
    let device = device(&sent.headers);
    let first = within(REQUEST_LIMIT, async {
        let sent_body = sent.body?;
        let carried = account::carried(state, accounts, &sent.headers).await?;
        let asked: Asked = body::take(sent_body.as_ref(), &REQUEST)?;
        route.key(&sent.headers, sent_body.as_ref())?;
        Ok((asked, carried))
    });
    let (asked, carried) = first.await?;
    let client = sent.client.ok_or(ReadError::Unstated)?;
    let proof = tokio::time::timeout(VENDOR_LIMIT, prove(accounts, &asked, client));
    let proven = Proven {
        user: proof.await.unwrap_or_else(|_| Err(away()))?,
        device,
        invite_code: asked.invite_code,
        client,
        carried,
    };
    let token = token()?;
    let token_hash = account::hex(&Sha256::digest(&token));
    let account = within(REQUEST_LIMIT, open(state, accounts, proven, token_hash)).await?;
    let seconds = state.settings.now().gate.session_absolute_ms / 1000;
    let cookie = format!(
        "{}={token}; Max-Age={seconds}; Path=/; HttpOnly; Secure; SameSite=Lax",
        account::COOKIE
    );
    let mut cookie = HeaderValue::from_str(&cookie).map_err(|_| ReadError::InvalidOutput)?;
    cookie.set_sensitive(true);
    let headers = [
        (header::CONTENT_TYPE, JSON),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (header::SET_COOKIE, cookie),
    ];
    Ok((route.status, headers, account.to_string()).into_response())
}

pub(super) async fn create_session(State(state): State<super::State>, sent: Sent) -> Response {
    let Some(accounts) = &state.accounts else {
        return Problem::not_implemented("createSession").into_response();
    };
    answer(&state, accounts, sent).await.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_is_named_by_its_browser_and_system() {
        let windows = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
        let phone =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/131.0 Safari/604.1";
        let late = format!("{}Firefox/1", "x".repeat(512));
        for (agent, name) in [
            (windows, "Chrome on Windows"),
            (&format!("{windows} Edg/131.0"), "Edge on Windows"),
            (&format!("{windows} OPR/9"), "Opera on Windows"),
            (phone, "Chrome on iOS"),
            ("Linux; Android 15", "Android"),
            ("Firefox/1", "Firefox"),
            ("curl/8", "Unknown device"),
            (&late, "Unknown device"),
        ] {
            let value = HeaderValue::from_str(agent).unwrap();
            let headers = HeaderMap::from_iter([(header::USER_AGENT, value)]);
            assert_eq!(device(&headers), name, "{agent}");
        }
        assert_eq!(device(&HeaderMap::new()), "Unknown device");
    }

    #[test]
    fn no_two_sessions_have_one_token() {
        let (one, other) = (token().unwrap(), token().unwrap());
        assert_eq!(one.len(), 43);
        assert_ne!(one, other);
    }
}
