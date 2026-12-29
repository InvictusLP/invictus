//! `GET /v1/operations` and `GET /v1/operations/{id}`: what an account asked for and how far each came. Only what is
//! stored is said: there is no signal for `confirmations` or `detail`, so both are null.
use std::collections::HashMap;

use axum::{
    extract::{Path, RawQuery, State, rejection::PathRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    address, chain_slug,
    document::{List, PublicId, Text},
    http::Problem,
    input::Input,
    path::public_id,
    review::{Review, STEP_LIMIT, Step},
    store::{Param, Statement, parse, parse_one},
    tokens::literal,
    unix_seconds, wallets,
    write::{self, Route, Sent, Write},
};

const KINDS: [&str; 17] = [
    "zap",
    "create-position",
    "add",
    "remove",
    "close",
    "claim-fees",
    "rebalance",
    "swap",
    "limit-order",
    "cancel-order",
    "create-pool",
    "send",
    "transfer",
    "distribute",
    "consolidate",
    "bridge",
    "revoke",
];
const SUBJECTS: [&str; 6] = [
    "pool",
    "position",
    "wallet",
    "token",
    "operation",
    "account",
];
const FINAL: &str = "('expired', 'abandoned', 'finalized', 'failed', 'dropped')";

/// The operations `matching` picks, each with its subjects and its steps with their latest attempt. The review is read
/// only while it can still be confirmed.
fn statement(matching: &str, params: Vec<Param>) -> Statement {
    let sql = format!(
        "
SELECT o.public_id AS id, o.kind, ch.caip2, o.status, o.summary, o.error,
  CASE WHEN o.status = 'review' THEN o.review END AS review,
  extract(epoch FROM o.created_at)::bigint AS created, extract(epoch FROM o.updated_at)::bigint AS updated,
  (SELECT extract(epoch FROM min(a.first_sent_at))::bigint FROM execution.attempts a
    JOIN execution.steps s ON s.id = a.step_id WHERE s.operation_id = o.id) AS submitted,
  w.vm, encode(w.address, 'hex') AS address,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('type', s.kind, 'id', s.ref) ORDER BY s.kind, s.ref), '[]')
    FROM execution.operation_subjects s WHERE s.operation_id = o.id) AS subjects,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('index', s.idx, 'step', s.kind, 'status', s.status,
      'caip2', sc.caip2, 'hash', encode(a.tx_hash, 'hex'), 'block', a.included_block::text) ORDER BY s.idx), '[]')
    FROM execution.steps s
    JOIN network.chains sc ON sc.chain_no = s.chain_no
    LEFT JOIN LATERAL (SELECT tx_hash, included_block FROM execution.attempts
      WHERE step_id = s.id ORDER BY id DESC LIMIT 1) a ON true
    WHERE s.operation_id = o.id) AS steps
FROM (SELECT * FROM execution.operations o {matching}) o
JOIN wallet.wallets w ON w.id = o.wallet_id AND w.principal_id = o.principal_id
LEFT JOIN network.chains ch ON ch.chain_no = o.chain_no
ORDER BY o.created_at DESC, o.id DESC"
    );
    Statement::new(sql, params)
}

#[derive(Deserialize)]
struct Fault {
    code: Option<String>,
    message: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Subject {
    r#type: String,
    id: Text<1, 200>,
}

#[derive(Deserialize)]
struct StoredStep {
    index: u8,
    step: Step,
    status: String,
    caip2: String,
    hash: Option<String>,
    block: Option<String>,
}

#[derive(Deserialize)]
struct Row {
    id: PublicId,
    kind: String,
    caip2: Option<String>,
    status: String,
    summary: Text<1, 200>,
    error: Option<Fault>,
    review: Option<Review>,
    created: u64,
    updated: u64,
    submitted: Option<u64>,
    vm: String,
    address: String,
    subjects: List<Subject, 0, 100>,
    steps: List<StoredStep, 0, STEP_LIMIT>,
}

impl StoredStep {
    fn hash(&self) -> Result<Option<String>, ReadError> {
        let chain = chain_slug(&self.caip2)?;
        let hash = self.hash.as_deref();
        hash.map(|hash| address::transaction(chain, hash))
            .transpose()
    }
}

/// The first 300 characters, as JavaScript counts them.
fn cut(message: &str) -> String {
    let units: Vec<u16> = message.encode_utf16().take(300).collect();
    String::from_utf16_lossy(&units)
}

impl Row {
    fn error(&self) -> Result<Option<Value>, ReadError> {
        let Some(fault) = &self.error else {
            return Ok(None);
        };
        let Some(code) = fault.code.as_deref().filter(|code| !code.is_empty()) else {
            return Ok(None);
        };
        if code.chars().count() > 64 {
            return Err(ReadError::InvalidOutput);
        }
        let message = cut(fault.message.as_deref().unwrap_or_default());
        Ok(Some(json!({"code": code, "message": message})))
    }

    fn wire(&self) -> Result<Value, ReadError> {
        // Its order is not stored in a form this read can state, and a guess would be an invented value.
        if self.kind == "limit-order" {
            return Err(ReadError::Unstated);
        }
        let steps = &self.steps.0;
        let last = steps.iter().rev().find(|step| step.hash.is_some());
        let is_open = matches!(self.status.as_str(), "submitted" | "pending");
        let awaiting = steps
            .iter()
            .find(|step| is_open && step.status == "waiting")
            .map(|step| json!({"index": step.index}));
        let chain = self.caip2.as_deref().map(chain_slug).transpose()?;
        let steps = steps
            .iter()
            .map(|step| {
                Ok(json!({
                    "index": step.index, "step": step.step, "status": step.status, "txHash": step.hash()?,
                }))
            })
            .collect::<Result<Vec<_>, ReadError>>()?;
        Ok(json!({
            "id": self.id,
            "kind": self.kind,
            "subjects": self.subjects,
            "chain": chain,
            "wallet": wallets::reference(&self.vm, &self.address)?,
            "status": self.status,
            "review": self.review,
            "awaiting": awaiting,
            "txHash": last.map(StoredStep::hash).transpose()?.flatten(),
            "confirmations": null,
            "includedAt": last.and_then(|step| step.block.as_deref()),
            "summary": self.summary,
            "detail": null,
            "steps": steps,
            "order": null,
            "error": self.error()?,
            "source": "chain",
            "createdAt": self.created,
            "submittedAt": self.submitted,
            "updatedAt": self.updated,
        }))
    }
}

struct Query {
    kind: Option<&'static str>,
    subject: Option<(String, String)>,
    is_final: Option<bool>,
    page: Page,
}

fn parse_query(raw: Option<&str>) -> Result<Query, Problem> {
    let mut input = Input::query(raw)?;
    let kind = input.choice("kind", &KINDS, None);
    let subject = input.subject("subject", &SUBJECTS, 3, 210);
    let status = input.choice("status", &["open", "final"], None);
    let cursor = input.text("cursor", 1, 64, None);
    let limit = input.integer("limit", 1, 100, 20);
    input.finish()?;
    Ok(Query {
        kind,
        subject,
        is_final: status.map(|status| status == "final"),
        page: Page::new(cursor.as_deref(), limit)?,
    })
}

impl Query {
    fn statement(&self) -> Statement {
        let mut params: Vec<Param> = Vec::new();
        let mut bind = |param: Param| {
            params.push(param);
            params.len()
        };
        let mut only = Vec::new();
        if let Some(kind) = self.kind {
            only.push(format!("o.kind = ${}::text", bind(kind.into())));
        }
        if let Some(is_final) = self.is_final {
            let not = if is_final { "" } else { "NOT" };
            only.push(format!("o.status {not} IN {FINAL}"));
        }
        if let Some((kind, id)) = &self.subject {
            let (at, reference) = (bind(kind.as_str().into()), bind(id.as_str().into()));
            // A pool also matches the account's positions in it: a position's id starts with its pool's.
            let positions = if kind == "pool" {
                let inside = bind(format!("{}:%", literal(id)).as_str().into());
                format!("OR (s.kind = 'position' AND s.ref LIKE ${inside}::text)")
            } else {
                String::new()
            };
            only.push(format!(
                "EXISTS (SELECT 1 FROM execution.operation_subjects s WHERE s.operation_id = o.id
                   AND ((s.kind = ${at}::text AND s.ref = ${reference}::text) {positions}))"
            ));
        }
        let [limit, offset] = [self.page.limit + 1, self.page.offset]
            .map(|number| format!("${}::bigint", bind(Param::Integer(number))));
        let filter = if only.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", only.join(" AND "))
        };
        let matching =
            format!("{filter} ORDER BY o.created_at DESC, o.id DESC LIMIT {limit} OFFSET {offset}");
        statement(&matching, params)
    }
}

async fn list(state: super::State, caller: Caller, query: Query) -> Result<Value, ReadError> {
    let [mut rows] = state.store.read_as(&caller, [query.statement()]).await?;
    // Cut before it is read: of the row past the page only that it is there counts.
    let next = query.page.cut(&mut rows);
    let items = rows
        .iter()
        .map(|row| parse_one::<Row>(row)?.wire())
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"items": items, "nextCursor": next, "asOf": unix_seconds()?}))
}

pub(super) async fn list_operations(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || parse_query(raw.as_deref());
    account::answer(state, &headers, "listOperations", query, list).await
}

/// One operation of the account; another account's is a 404.
async fn one(state: super::State, caller: Caller, id: String) -> Result<Value, ReadError> {
    let find = statement("WHERE o.public_id = $1::text", vec![id.as_str().into()]);
    let [rows] = state.store.read_as(&caller, [find]).await?;
    let row = parse::<Row>(&rows)?.pop();
    row.ok_or_else(|| Problem::not_found("Not found"))?.wire()
}

pub(super) async fn get_operation(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    account::answer(state, &headers, "getOperation", || public_id(path), one).await
}

const LOCK: &str =
    "SELECT id, status FROM execution.operations WHERE public_id = $1::text FOR UPDATE";
const CLOSE: &str = "
UPDATE execution.operations SET status = 'abandoned', finished_at = now(), updated_at = now() WHERE id = $1::text::uuid";
const RELEASE: &str = "
UPDATE execution.reservations SET released_at = now() WHERE operation_id = $1::text::uuid AND released_at IS NULL";

#[derive(Deserialize)]
struct Reviewed {
    id: String,
    status: String,
}

/// Ends a review that was never signed and lets go what it held. The row is locked, so a confirmation that races it
/// sees one or the other. One already closed is left as it is.
async fn abandon(_: &super::State, write: &mut Write, id: String) -> Result<Value, ReadError> {
    let found: Option<Reviewed> = write.first(LOCK, vec![id.as_str().into()]).await?;
    let found = found.ok_or_else(|| Problem::not_found("Not found"))?;
    match found.status.as_str() {
        "abandoned" | "expired" => {}
        "review" => {
            for sql in [CLOSE, RELEASE] {
                write.run(sql, vec![found.id.as_str().into()]).await?;
            }
        }
        _ => {
            let title = "A step of this operation was already signed";
            return Err(Problem::conflict("operation_signed", title).into());
        }
    }
    Ok(Value::Null)
}

pub(super) async fn abandon_operation(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "abandonOperation",
        "delete /v1/operations/{id}",
        StatusCode::NO_CONTENT,
    );
    write::answer(state, sent, route, |path, _| public_id(path), abandon).await
}
