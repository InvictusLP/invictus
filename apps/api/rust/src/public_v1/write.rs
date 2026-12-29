//! A write of the signed-in account. The claim of its `Idempotency-Key`, what it changes, its audit record and the
//! answer kept for a repeat are one transaction: a write that fails leaves nothing, and one whose answer was lost on the
//! way is answered with that same answer. (TypeScript commits the three apart, so a crash between them runs a write
//! twice.) Two writes with one key do not run side by side: the second waits for the first and is answered with it.
use std::{convert::Infallible, net::IpAddr};

use axum::{
    body::{Body, to_bytes},
    extract::{FromRequest, FromRequestParts, Path, Request},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{AssertSqlSafe, PgPool, Postgres, Transaction};

use super::{
    ALLOW_POLICIES, REQUEST_LIMIT, ReadError, SET_STATEMENT_TIMEOUT, State,
    account::{self, Caller, PRIVATE},
    address, body,
    http::{JSON, Problem},
    path::Parts,
    store::{Param, SET_PRINCIPAL, Statement, parse},
};

const CLAIM: &str = "
INSERT INTO system.idempotency_keys (principal_id, key, route, request_hash, resource, response_status, expires_at)
VALUES ($1::text::uuid, $2::text, $3::text, $4::bytea, '', 0, now() + $5::bigint * interval '1 second')
ON CONFLICT (principal_id, key) DO UPDATE
  SET route = excluded.route, request_hash = excluded.request_hash, response_status = 0, response = NULL,
      expires_at = excluded.expires_at
  WHERE system.idempotency_keys.expires_at < now()";
const CLAIMED: &str = "
SELECT route, encode(request_hash, 'hex') AS request, response_status AS status, response
FROM system.idempotency_keys WHERE key = $1::text";
const KEEP: &str = "
UPDATE system.idempotency_keys SET response_status = $2::bigint, response = $3::text::jsonb,
  expires_at = now() + $4::bigint * interval '1 second' WHERE key = $1::text";
const RELEASE: &str = "
UPDATE system.idempotency_keys SET expires_at = now() - interval '1 second' WHERE key = $1::text";
const AUDIT: &str = "
SELECT audit.append('principal', $1::text::uuid, $2::text, $3::text, $4::text::jsonb, $5::text::inet)";

/// Where the request came from, as the process that serves the router knows it: behind a proxy the socket's peer is the
/// proxy. A write that is audited is refused without it.
#[derive(Clone, Copy, Debug)]
pub struct Client(pub IpAddr);

/// A write of the contract, as its registry entry states it.
pub(super) struct Route {
    pub(super) operation: &'static str,
    /// The method and path template a key is held for, the same text as in TypeScript.
    pub(super) name: &'static str,
    pub(super) status: StatusCode,
}

impl Route {
    pub(super) const fn new(
        operation: &'static str,
        name: &'static str,
        status: StatusCode,
    ) -> Self {
        Self {
            operation,
            name,
            status,
        }
    }

    /// The key the request must carry; a delete is the same however often it is sent, and takes none.
    pub(super) fn key(
        &self,
        headers: &HeaderMap,
        body: Option<&Value>,
    ) -> Result<Option<Key>, Problem> {
        if self.name.starts_with("delete ") {
            return Ok(None);
        }
        let mut given = headers.get_all("idempotency-key").iter();
        let key = given
            .next()
            .filter(|_| given.next().is_none())
            .and_then(|key| key.to_str().ok())
            .filter(|key| {
                (8..=128).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic())
            })
            .ok_or_else(|| {
                Problem::refused("idempotency_key_required", "Idempotency-Key required").with(
                    "detail",
                    "Send an Idempotency-Key header of 8 to 128 visible characters.",
                )
            })?;
        // `serde_json` keeps an object's keys sorted, so the same body in another order is the same request.
        let body = Sha256::digest(body.unwrap_or(&Value::Null).to_string());
        let request = Sha256::digest(format!("{}\n{}", self.name, account::hex(&body)));
        Ok(Some(Key {
            text: key.to_owned(),
            request: request.to_vec(),
        }))
    }
}

pub(super) struct Key {
    text: String,
    request: Vec<u8>,
}

/// A request of a write, as it was sent.
pub(super) struct Sent {
    uri: String,
    pub(super) headers: HeaderMap,
    pub(super) path: Parts,
    pub(super) body: Result<Option<Value>, Problem>,
    pub(super) client: Option<IpAddr>,
}

async fn json_of(headers: &HeaderMap, body: Body, most: usize) -> Result<Option<Value>, Problem> {
    let too_large = || {
        Problem::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload_too_large",
            "Payload too large",
        )
    };
    let stated = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok()?.parse::<usize>().ok());
    if stated.is_some_and(|length| length > most) {
        return Err(too_large());
    }
    let bytes = tokio::time::timeout(REQUEST_LIMIT, to_bytes(body, most))
        .await
        .map_err(|_| Problem::refused("invalid_request", "Invalid request"))?
        .map_err(|_| too_large())?;
    // Empty text named as JSON is not JSON.
    if bytes.is_empty() && !headers.contains_key(header::CONTENT_TYPE) {
        return Ok(None);
    }
    // A body of `null` is one that was not sent.
    body::read(&bytes)
        .map(|body| Some(body).filter(|body| !body.is_null()))
        .ok_or_else(|| Problem::refused("invalid_request", "Invalid request"))
}

impl FromRequest<State> for Sent {
    type Rejection = Infallible;

    async fn from_request(request: Request, state: &State) -> Result<Self, Self::Rejection> {
        let (mut parts, body) = request.into_parts();
        let path = Path::from_request_parts(&mut parts, state).await;
        let most = state.settings.now().runtime.max_body_bytes;
        Ok(Self {
            uri: parts.uri.path().to_owned(),
            path,
            body: json_of(&parts.headers, body, most).await,
            client: parts.extensions.get::<Client>().map(|client| client.0),
            headers: parts.headers,
        })
    }
}

/// The transaction of one write, scoped by row security to the account that makes it.
pub(super) struct Write {
    tx: Transaction<'static, Postgres>,
    pub(super) caller: Caller,
    client: Option<IpAddr>,
    cookie: Option<&'static str>,
}

/// A statement that also changes rows cannot be a subquery, so its rows are taken from a `WITH`.
fn answering(sql: &str) -> String {
    format!("WITH answer AS ({sql}) SELECT row_to_json(answer)::text FROM answer")
}

impl Write {
    async fn begin(
        pool: &PgPool,
        caller: Caller,
        client: Option<IpAddr>,
    ) -> Result<Self, ReadError> {
        let mut tx = pool.begin().await?;
        for setting in [SET_STATEMENT_TIMEOUT, ALLOW_POLICIES] {
            sqlx::query(setting).execute(&mut *tx).await?;
        }
        sqlx::query(SET_PRINCIPAL)
            .bind(&caller.principal)
            .execute(&mut *tx)
            .await?;
        if let Some(subject) = caller.telegram_subject.as_deref() {
            super::internal::verify_link(&mut tx, subject, true).await?;
        }
        Ok(Self {
            tx,
            caller,
            client,
            cookie: None,
        })
    }

    /// The rows a statement reads or gives back, as JSON.
    pub(super) async fn rows(&mut self, statement: Statement) -> Result<Vec<String>, ReadError> {
        let sql = AssertSqlSafe(answering(&statement.sql));
        let rows = sqlx::query_scalar_with(sql, statement.arguments()?);
        Ok(rows.fetch_all(&mut *self.tx).await?)
    }

    pub(super) async fn first<T: DeserializeOwned>(
        &mut self,
        sql: &str,
        params: Vec<Param>,
    ) -> Result<Option<T>, ReadError> {
        let rows = self.rows(Statement::new(sql, params)).await?;
        Ok(parse(&rows)?.into_iter().next())
    }

    async fn execute(
        &mut self,
        sql: &str,
        params: Vec<Param>,
    ) -> Result<Result<u64, ()>, ReadError> {
        let statement = Statement::new(sql, params);
        let query = sqlx::query_with(AssertSqlSafe(statement.sql.clone()), statement.arguments()?);
        match query.execute(&mut *self.tx).await {
            Ok(done) => Ok(Ok(done.rows_affected())),
            Err(sqlx::Error::Database(error)) if error.is_unique_violation() => Ok(Err(())),
            Err(error) => Err(error.into()),
        }
    }

    /// Runs a statement and says how many rows it changed.
    pub(super) async fn run(&mut self, sql: &str, params: Vec<Param>) -> Result<u64, ReadError> {
        self.execute(sql, params)
            .await?
            .map_err(|()| ReadError::Unavailable)
    }

    /// Runs a statement that takes a name only one account can hold; the refusal when another one does.
    pub(super) async fn take(
        &mut self,
        sql: &str,
        params: Vec<Param>,
        taken: &'static str,
    ) -> Result<(), ReadError> {
        let changed = self.execute(sql, params).await?;
        changed.map_err(|()| Problem::conflict("taken", taken))?;
        Ok(())
    }

    /// Appends to the audit log, in the transaction of what it records. A detail is a short code or a count, never
    /// text a person wrote.
    pub(super) async fn audit(
        &mut self,
        action: &str,
        subject: Option<&str>,
        details: Value,
    ) -> Result<(), ReadError> {
        let client = self.client.ok_or(ReadError::Unstated)?;
        let params = vec![
            self.caller.principal.as_str().into(),
            action.into(),
            Param::Text(subject.map(str::to_owned)),
            Param::Text(Some(details.to_string())),
            Param::Text(Some(client.to_string())),
        ];
        self.run(AUDIT, params).await?;
        Ok(())
    }

    /// The answer also drops the session's cookie.
    pub(super) fn clear_cookie(&mut self) {
        self.cookie = Some(account::CLEARED);
    }

    /// Claims the key, or gives the answer the first write with it had.
    async fn claim(
        &mut self,
        key: &Key,
        route: &Route,
        retain: i64,
    ) -> Result<Option<Kept>, ReadError> {
        let params = vec![
            self.caller.principal.as_str().into(),
            key.text.as_str().into(),
            route.name.into(),
            Param::Bytes(Some(key.request.clone())),
            Param::Integer(retain),
        ];
        if self.run(CLAIM, params).await? == 1 {
            return Ok(None);
        }
        let busy = |title| Problem::conflict("idempotency_in_progress", title).retry_after(1);
        let params = vec![key.text.as_str().into()];
        let kept: Kept = self
            .first(CLAIMED, params)
            .await?
            .ok_or_else(|| busy("Try the write again"))?;
        if kept.route != route.name || address::bytes(&kept.request).as_ref() != Some(&key.request)
        {
            return Err(Problem::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "idempotency_key_reused",
                "This Idempotency-Key was used for another request",
            )
            .into());
        }
        // Only the TypeScript api commits a claim before its write is done.
        if kept.status == 0 {
            return Err(busy("The first write with this key is still running").into());
        }
        Ok(Some(kept))
    }

    /// Keeps the answer beside its key. One too large to be kept lets the key go; what was written stays.
    async fn keep(&mut self, key: &Key, answer: &Answer, retain: i64) -> Result<(), ReadError> {
        let body = (!answer.body.is_null()).then(|| answer.body.to_string());
        let params = vec![
            key.text.as_str().into(),
            Param::Integer(answer.status.as_u16().into()),
            Param::Text(body),
            Param::Integer(retain),
        ];
        sqlx::query("SAVEPOINT answer")
            .execute(&mut *self.tx)
            .await?;
        let statement = Statement::new(KEEP, params);
        let kept = sqlx::query_with(KEEP, statement.arguments()?)
            .execute(&mut *self.tx)
            .await;
        match kept {
            Ok(_) => Ok(()),
            Err(sqlx::Error::Database(error)) if error.is_check_violation() => {
                sqlx::query("ROLLBACK TO SAVEPOINT answer")
                    .execute(&mut *self.tx)
                    .await?;
                self.run(RELEASE, vec![key.text.as_str().into()]).await?;
                Ok(())
            }
            Err(error) => Err(error.into()),
        }
    }
}

#[derive(Deserialize)]
struct Kept {
    route: String,
    request: String,
    status: u16,
    response: Option<Value>,
}

struct Answer {
    status: StatusCode,
    /// Null for an answer without one.
    body: Value,
    cookie: Option<&'static str>,
    is_repeat: bool,
}

impl IntoResponse for Answer {
    fn into_response(self) -> Response {
        let mut response = if self.body.is_null() {
            self.status.into_response()
        } else {
            let json = [(header::CONTENT_TYPE, JSON)];
            (self.status, json, self.body.to_string()).into_response()
        };
        let headers = response.headers_mut();
        headers.insert(header::CACHE_CONTROL, PRIVATE);
        if let Some(cookie) = self.cookie {
            headers.insert(header::SET_COOKIE, HeaderValue::from_static(cookie));
        }
        if self.is_repeat {
            let name = HeaderName::from_static("idempotent-replayed");
            headers.insert(name, HeaderValue::from_static("true"));
        }
        response
    }
}

/// Answers a write. The caller is checked before the input, the input before the key, and nothing is changed until all
/// three hold; `run` gives the body of the answer, null for none.
pub(super) async fn answer<Q>(
    state: State,
    sent: Sent,
    route: Route,
    parse: impl FnOnce(Parts, Option<&Value>) -> Result<Q, Problem>,
    run: impl AsyncFnOnce(&State, &mut Write, Q) -> Result<Value, ReadError>,
) -> Response {
    let Some(accounts) = &state.accounts else {
        return Problem::not_implemented(route.operation).into_response();
    };
    let Sent {
        uri,
        headers,
        path,
        body,
        client,
    } = sent;
    let answer = async {
        let sent_body = body?;
        let body = sent_body.as_ref();
        let caller = account::resolve(&state, &headers).await?;
        let input = parse(path, body)?;
        let mut key = route.key(&headers, body)?;
        if let (Some(key), Some(subject)) = (&mut key, &caller.telegram_subject) {
            // A key cannot replay a public write or a change to another rule or chat.
            key.request = Sha256::new()
                .chain_update(&key.request)
                .chain_update(subject)
                .chain_update(uri)
                .finalize()
                .to_vec();
        }
        let retain = state.settings.now().idempotency.retain_seconds;
        let mut write = Write::begin(&accounts.writer, caller, client).await?;
        if let Some(key) = &key
            && let Some(kept) = write.claim(key, &route, retain).await?
        {
            return Ok(Answer {
                status: StatusCode::from_u16(kept.status).map_err(|_| ReadError::InvalidOutput)?,
                body: kept.response.unwrap_or(Value::Null),
                cookie: None,
                is_repeat: true,
            });
        }
        let body = run(&state, &mut write, input).await?;
        let answer = Answer {
            status: route.status,
            body,
            cookie: write.cookie,
            is_repeat: false,
        };
        if let Some(key) = &key {
            write.keep(key, &answer, retain).await?;
        }
        write.tx.commit().await.map_err(ReadError::from)?;
        Ok::<_, Problem>(answer)
    };
    match tokio::time::timeout(REQUEST_LIMIT, answer).await {
        Ok(Ok(answer)) => answer.into_response(),
        Ok(Err(problem)) => problem.into_response(),
        // Dropped with its transaction: nothing was written, or all of it was and a repeat is answered.
        Err(_) => Problem::from(ReadError::Unavailable).into_response(),
    }
}

/// What two parts of a request give, or one refusal of both.
pub(super) fn both<A, B>(
    one: Result<A, Problem>,
    other: Result<B, Problem>,
) -> Result<(A, B), Problem> {
    match (one, other) {
        (Ok(one), Ok(other)) => Ok((one, other)),
        (Err(one), Err(other)) => Err(one.and(other)),
        (Err(problem), _) | (_, Err(problem)) => Err(problem),
    }
}
