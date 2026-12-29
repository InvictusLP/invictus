//! Internal listener. Only the explicit service routes below can reach a linked account.
//! The host supplies both the service credential and the key provider. No cookie is consulted.
use super::{
    Accounts, Cache, REQUEST_LIMIT, ReadError, RouterError, SET_STATEMENT_TIMEOUT, Settings, State,
    Store,
    account::{self, Caller, PRIVATE},
    alerts,
    body::{self, Shape, required},
    document,
    http::{self, JSON, Problem},
    inbox,
    input::Input,
    not_found, path, positions, profile,
    store::{Statement, parse},
    summary, telegram, wallets, web_origin,
    write::{self, Route, Sent, Write},
};
use axum::{
    Router,
    extract::{RawQuery, Request, State as App},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use std::sync::Arc;

/// HMAC-SHA-256 over the domain-prefixed user id and AES-256-GCM with that subject as AAD.
/// A sealed chat contains the fresh 12-byte nonce, ciphertext and 16-byte tag, in order.
pub trait TelegramKeys: Send + Sync {
    fn subject(&self, user: &str) -> String;
    fn seal(&self, chat: &str, subject: &str) -> Option<Vec<u8>>;
    fn open(&self, sealed: &[u8], subject: &str) -> Option<String>;
}

#[derive(Clone)]
struct Gate {
    digest: [u8; 32],
    configured: bool,
}

pub async fn router(
    origin: &str,
    accounts: Accounts,
    credential: &str,
    keys: Option<Arc<dyn TelegramKeys>>,
) -> Result<Router, RouterError> {
    if credential.len() < 32 || !credential.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(RouterError::Credential);
    }
    let web = web_origin(origin).ok_or(RouterError::WebOrigin)?;
    let store = Store::Sqlx(accounts.writer.clone());
    let settings = Settings::kept(store.clone())
        .await
        .map_err(|_| RouterError::Settings)?;
    let guard = Gate {
        digest: Sha256::digest(credential).into(),
        configured: keys.is_some(),
    };
    let state = State {
        store,
        cache: Arc::new(Cache::new(settings.clone())),
        settings,
        web: Arc::new(web),
        accounts: Some(accounts),
        telegram: keys,
    };
    let routes = Router::new()
        .route("/v1/telegram/link", post(link))
        .route("/v1/telegram/deliveries", get(deliveries))
        .route("/v1/telegram/deliveries/{id}/ack", post(ack))
        .route("/v1/telegram/status", get(status))
        .route("/v1/telegram/positions", get(positions::handle))
        .route("/v1/telegram/positions/{id}", get(positions::one))
        .route(
            "/v1/telegram/inbox",
            get(inbox::handle).patch(inbox::mark_read),
        )
        .route("/v1/telegram/rules", get(alerts::handle))
        .route(
            "/v1/telegram/rules/{id}",
            get(alerts::one).patch(alerts::update),
        )
        .route("/v1/telegram/result", get(summary::handle))
        .route("/v1/telegram/sessions", get(profile::list_sessions))
        .route("/v1/telegram/wallets", get(wallets::list_wallets))
        .route("/v1/telegram/unlink", post(unlink))
        .route("/v1/telegram/unreachable", post(unreachable))
        .fallback(not_found)
        .method_not_allowed_fallback(not_found)
        .with_state(state);
    Ok(Router::new()
        .fallback_service(routes)
        .layer(from_fn_with_state(guard, gate)))
}

fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}
async fn gate(App(guard): App<Gate>, request: Request, next: Next) -> Response {
    let trace = http::trace_id(request.headers());
    let authorized = single(request.headers(), "authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|token| {
            let sent = Sha256::digest(token);
            sent.iter()
                .zip(guard.digest)
                .fold(0u8, |diff, (a, b)| diff | std::hint::black_box(a ^ b))
                == 0
        });
    let mut response = if !authorized {
        Problem::new(
            StatusCode::UNAUTHORIZED,
            "unauthenticated",
            "Authentication required",
        )
        .into_response()
    } else if !guard.configured {
        let title = match request.uri().path() {
            "/v1/telegram/link" => "Linking is not available now",
            "/v1/telegram/deliveries" => "Delivery is not available now",
            _ => "Commands are not available now",
        };
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "telegram_unavailable",
            title,
        )
        .into_response()
    } else {
        tokio::time::timeout(REQUEST_LIMIT, next.run(request))
            .await
            .unwrap_or_else(|_| Problem::from(ReadError::Unavailable).into_response())
    };
    if let Some(problem) = response.extensions_mut().remove::<Problem>() {
        response = problem.render(&trace)
    }
    for (name, value) in http::SECURITY {
        if !matches!(name, "vary" | "strict-transport-security") {
            response
                .headers_mut()
                .insert(name, HeaderValue::from_static(value));
        }
    }
    response
}
fn user(text: &str) -> bool {
    (1..=20).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}
fn keys(state: &State) -> Result<&dyn TelegramKeys, Problem> {
    state
        .telegram
        .as_deref()
        .ok_or_else(|| ReadError::Unavailable.into())
}
fn pool(state: &State) -> Result<&PgPool, Problem> {
    Ok(&state
        .accounts
        .as_ref()
        .ok_or(ReadError::Unavailable)?
        .writer)
}
fn no_link() -> Problem {
    Problem::not_found("No such link")
}
/// Verify the active identity in the same snapshot as its rows. A mutation locks it through
/// commit so a concurrent unlink cannot leave a previously resolved caller able to write.
pub(super) async fn verify_link(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    subject: &str,
    writing: bool,
) -> Result<(), ReadError> {
    let sql = if writing {
        "SELECT 1 FROM users.identities WHERE provider='telegram' AND subject=$1 AND unlinked_at IS NULL FOR UPDATE"
    } else {
        "SELECT 1 FROM users.identities WHERE provider='telegram' AND subject=$1 AND unlinked_at IS NULL"
    };
    sqlx::query(sql)
        .bind(subject)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(no_link)?;
    Ok(())
}

pub(super) async fn linked(
    pool: &PgPool,
    keys: &dyn TelegramKeys,
    headers: &HeaderMap,
) -> Result<Caller, Problem> {
    let id = single(headers, "x-telegram-user")
        .filter(|s| user(s))
        .ok_or_else(no_link)?;
    principal(pool, keys, id).await
}
async fn principal(pool: &PgPool, keys: &dyn TelegramKeys, id: &str) -> Result<Caller, Problem> {
    let subject = keys.subject(id);
    let principal =
        sqlx::query_scalar::<_, Option<String>>("SELECT users.principal_of_telegram($1)::text")
            .bind(&subject)
            .fetch_one(pool)
            .await
            .map_err(ReadError::from)?
            .ok_or_else(no_link)?;
    Ok(Caller {
        principal,
        token_hash: String::new(),
        telegram_subject: Some(subject),
    })
}
fn answer(body: Value) -> Response {
    (
        [
            (header::CONTENT_TYPE, JSON),
            (header::CACHE_CONTROL, PRIVATE),
        ],
        body.to_string(),
    )
        .into_response()
}
fn done() -> Response {
    (StatusCode::NO_CONTENT, [(header::CACHE_CONTROL, PRIVATE)]).into_response()
}
async fn status(App(state): App<State>, RawQuery(raw): RawQuery) -> Result<Response, Problem> {
    let mut input = Input::query(raw.as_deref())?;
    let id = input.required_text("telegramUser", 1, 20);
    input.finish()?;
    let id = id
        .filter(|s| user(s))
        .ok_or_else(|| Problem::refused("invalid_request", "Invalid request"))?;
    let caller = principal(pool(&state)?, keys(&state)?, &id).await?;
    let [rows]=state.store.read_as(&caller,[Statement::new(
 "SELECT (SELECT count(*)::int FROM alert.notifications WHERE read_at IS NULL) AS \"unreadAlerts\",
 (SELECT count(*)::int FROM alert.rules WHERE deleted_at IS NULL) AS \"activeRules\"",vec![])]).await?;
    Ok(answer(
        parse::<Value>(&rows)?
            .pop()
            .ok_or(ReadError::InvalidOutput)?,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    code: String,
    telegram_user: String,
    chat_id: String,
}
const LINK: Shape = Shape::Closed(&[
    required(
        "code",
        Shape::Like(
            |s| s.len() == 8 && s.bytes().all(|b| telegram::ALPHABET.contains(&b)),
            "Invalid code",
        ),
    ),
    required("telegramUser", Shape::Like(user, "Invalid Telegram user")),
    required(
        "chatId",
        Shape::Like(|s| user(s.strip_prefix('-').unwrap_or(s)), "Invalid chat"),
    ),
]);
async fn link(App(state): App<State>, sent: Sent) -> Result<Response, Problem> {
    let input = sent.body?;
    let link: Link = body::take(input.as_ref(), &LINK)?;
    Route::new(
        "createTelegramLink",
        "post /v1/telegram/link",
        StatusCode::NO_CONTENT,
    )
    .key(&sent.headers, input.as_ref())?;
    let keys = keys(&state)?;
    let subject = keys.subject(&link.telegram_user);
    let sealed = keys
        .seal(&link.chat_id, &subject)
        .ok_or(ReadError::Unavailable)?;
    let ip = sent.client.ok_or(ReadError::Unstated)?;
    let mut tx = pool(&state)?.begin().await.map_err(ReadError::from)?;
    sqlx::query(SET_STATEMENT_TIMEOUT)
        .execute(&mut *tx)
        .await
        .map_err(ReadError::from)?;
    let (status, owner) = sqlx::query_as::<_, (String, Option<String>)>(
        "SELECT status,principal_id::text FROM users.link_telegram($1,$2,$3)",
    )
    .bind(Sha256::digest(link.code).to_vec())
    .bind(subject)
    .bind(sealed)
    .fetch_one(&mut *tx)
    .await
    .map_err(ReadError::from)?;
    match (status.as_str(), owner) {
        ("linked", Some(principal)) => {
            const AUDIT_LINK: &str = "SELECT audit.append('principal',$1::text::uuid,'identity_link','telegram','{\"method\":\"code\"}'::jsonb,$2::text::inet)";
            sqlx::query(AUDIT_LINK)
                .bind(principal)
                .bind(ip.to_string())
                .execute(&mut *tx)
                .await
                .map_err(ReadError::from)?;
            tx.commit().await.map_err(ReadError::from)?;
            Ok(done())
        }
        ("taken", _) => Err(Problem::conflict(
            "telegram_taken",
            "That Telegram user is linked elsewhere",
        )),
        ("invalid", _) => Err(Problem::not_found("No such code")),
        _ => Err(ReadError::InvalidOutput.into()),
    }
}
fn uuid(id: &str) -> bool {
    account::is_uuid(&id.to_ascii_lowercase())
}
async fn ack(App(state): App<State>, sent: Sent) -> Result<Response, Problem> {
    let id = path::public_id(sent.path)?;
    Route::new(
        "ackDelivery",
        "post /v1/telegram/deliveries/{id}/ack",
        StatusCode::NO_CONTENT,
    )
    .key(&sent.headers, sent.body?.as_ref())?;
    if !uuid(&id) {
        return Err(Problem::not_found("No such delivery"));
    }
    sqlx::query("SELECT alert.ack_telegram($1::text::uuid,true,NULL)")
        .bind(id)
        .execute(pool(&state)?)
        .await
        .map_err(ReadError::from)?;
    Ok(done())
}

fn delivery(row: &sqlx::postgres::PgRow, keys: &dyn TelegramKeys) -> Option<Value> {
    let subject: &str = row.try_get("subject").ok()?;
    let chat = keys.open(row.try_get("chat_id_encrypted").ok()?, subject)?;
    let message: Value = serde_json::from_str(row.try_get("message").ok()?).ok()?;
    let kind = message.get("kind")?.as_str()?;
    let text = message.get("text")?.as_str()?;
    let href = message.get("href")?;
    if !user(&chat)
        || !matches!(kind, "alert" | "operation")
        || !(1..=4096).contains(&text.chars().count())
        || !(href.is_null()
            || href.as_str().is_some_and(|s| {
                s.starts_with('/')
                    && !s.starts_with("//")
                    && !s.contains('\\')
                    && !s.chars().any(char::is_control)
                    && s.chars().count() <= 300
            }))
    {
        return None;
    }
    let id: &str = row.try_get("id").ok()?;
    let notification: &str = row.try_get("notification_id").ok()?;
    let rule: Option<&str> = row.try_get("rule_id").ok()?;
    let created: i64 = row.try_get("created").ok()?;
    let alert: &str = row.try_get("alert_kind").ok()?;
    let digest: bool = row.try_get("digest").ok()?;
    if !document::is_public_id(notification)
        || rule.is_some_and(|id| !document::is_public_id(id))
        || created < 0
    {
        return None;
    }
    Some(json!({
        "id":id,"telegramUser":chat,"kind":kind,"text":text,"href":href,"createdAt":created,
        "notificationId":notification,"alertKind":alert,"digest":digest,"ruleId":rule
    }))
}
async fn deliveries(App(state): App<State>, RawQuery(raw): RawQuery) -> Result<Response, Problem> {
    let mut input = Input::query(raw.as_deref())?;
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 50, 20);
    input.finish()?;
    if cursor.as_deref().is_some_and(|id| !uuid(id)) {
        return Err(Problem::refused("bad_cursor", "Bad cursor"));
    }
    let keys = keys(&state)?;
    let rows = sqlx::query(
        "SELECT delivery_id::text AS id,subject,chat_id_encrypted,message::text,
 floor(extract(epoch FROM created_at))::bigint AS created,notification_id,alert_kind,digest,rule_id
 FROM alert.telegram_delivery_details($1::bigint::integer,$2::text::uuid)",
    )
    .bind(limit + 1)
    .bind(cursor)
    .fetch_all(pool(&state)?)
    .await
    .map_err(ReadError::from)?;
    let mut items = Vec::new();
    for row in rows {
        match delivery(&row, keys) {
            Some(item) => items.push(item),
            None => eprintln!("Telegram delivery cannot be served"),
        }
    }
    let limit = usize::try_from(limit).map_err(|_| ReadError::InvalidOutput)?;
    let more = items.len() > limit;
    items.truncate(limit);
    let next = items
        .last()
        .filter(|_| more)
        .and_then(|item| item.get("id"));
    Ok(answer(json!({"items":items,"nextCursor":next})))
}

async fn change_link(_: &State, write: &mut Write, unlink: bool) -> Result<Value, ReadError> {
    let subject = write
        .caller
        .telegram_subject
        .as_deref()
        .ok_or(ReadError::Unstated)?;
    let sql = if unlink {
        "UPDATE users.identities SET unlinked_at=now(),chat_id_encrypted=NULL WHERE provider='telegram' AND subject=$1 AND unlinked_at IS NULL"
    } else {
        "UPDATE users.identities SET chat_id_encrypted=NULL WHERE provider='telegram' AND subject=$1 AND unlinked_at IS NULL"
    };
    if write.run(sql, vec![subject.into()]).await? != 1 {
        return Err(no_link().into());
    }
    write
        .audit(
            if unlink {
                "identity_unlink"
            } else {
                "telegram_unreachable"
            },
            Some("telegram"),
            json!({}),
        )
        .await?;
    Ok(Value::Null)
}
async fn unlink(App(state): App<State>, sent: Sent) -> Response {
    write::answer(
        state,
        sent,
        Route::new(
            "removeTelegramLink",
            "post /v1/telegram/unlink",
            StatusCode::NO_CONTENT,
        ),
        |_, _| Ok(true),
        change_link,
    )
    .await
}
async fn unreachable(App(state): App<State>, sent: Sent) -> Response {
    write::answer(
        state,
        sent,
        Route::new(
            "markTelegramUnreachable",
            "post /v1/telegram/unreachable",
            StatusCode::NO_CONTENT,
        ),
        |_, _| Ok(false),
        change_link,
    )
    .await
}
