//! `GET /v1/me/rewards/{leaderboard,referred,claims}`: the stored ranking, the users an account referred and its claims.
use axum::{
    extract::{RawQuery, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    address,
    body::{self, Shape, required},
    chain_slug,
    http::Problem,
    profile::{changeable, claimable, is_code},
    store::{Param, Statement, parse},
    unix_seconds,
    write::{self, Route, Sent, Write},
};

/// Rows per page, the contract's bound.
const PAGE: i64 = 50;

const LATEST: &str = "
SELECT id, extract(epoch FROM taken_at)::bigint AS at
FROM reward.leaderboard_snapshots ORDER BY taken_at DESC, id DESC LIMIT 1";
/// The snapshot `LATEST` gives: every statement of a read sees the same rows.
const SNAPSHOT: &str =
    "(SELECT id FROM reward.leaderboard_snapshots ORDER BY taken_at DESC, id DESC LIMIT 1)";
// The referrer's side only (the table also shows a user the row of their own referrer). The id is a stable digest of
// the referral, so the page never shows who a user is.
const REFERRED: &str = "
SELECT substr(encode(sha256(convert_to(r.referred_id::text, 'UTF8')), 'hex'), 1, 16) AS id,
  extract(epoch FROM r.attached_at)::bigint AS \"joinedAt\", r.kind, trunc(r.points)::text AS points,
  r.earned_usd::text AS \"earnedUsd\"
FROM reward.referrals r
WHERE r.referrer_id = nullif(current_setting('app.principal_id', true), '')::uuid
ORDER BY r.attached_at DESC, r.referred_id LIMIT $1::bigint OFFSET $2::bigint";
const CLAIMS: &str = "
SELECT c.public_id AS id, extract(epoch FROM c.requested_at)::bigint AS at, c.value_usd::text AS amount, ch.caip2,
  encode(w.address, 'hex') AS address, w.vm, c.status, encode(c.tx_hash, 'hex') AS tx_hash
FROM reward.claims c
JOIN network.chains ch ON ch.chain_no = c.chain_no
JOIN wallet.wallets w ON w.id = c.recipient_wallet_id AND w.principal_id = c.principal_id
ORDER BY c.requested_at DESC, c.id DESC LIMIT $1::bigint OFFSET $2::bigint";

impl Page {
    /// The page's rows and one more, so a further page is known without a count.
    pub(super) fn params(&self) -> Vec<Param> {
        vec![Param::Integer(self.limit + 1), Param::Integer(self.offset)]
    }
}

#[derive(Deserialize)]
struct Snapshot {
    at: u64,
}

#[derive(Deserialize, Serialize)]
struct Ranked {
    rank: u32,
    id: String,
    tier: u16,
    total: String,
    trading: String,
    referral: String,
}

#[derive(Deserialize)]
struct Me {
    id: String,
    rank: Option<u32>,
    ranked_total: Option<String>,
    total: Option<String>,
}

/// A page of the ranking by pseudonymous id, with the account's own place. Before the first snapshot there is no time
/// to claim, so the answer is 503, not an empty page with a made-up time.
async fn leaderboard(state: super::State, caller: Caller, page: Page) -> Result<Value, ReadError> {
    let ranked = format!(
        "SELECT rank, public_id AS id, tier, trunc(points_total)::text AS total,
           trunc(points_trading)::text AS trading, trunc(points_referral)::text AS referral
         FROM reward.leaderboard WHERE snapshot_id = {SNAPSHOT}
         ORDER BY rank LIMIT $1::bigint OFFSET $2::bigint"
    );
    let me = format!(
        "SELECT p.public_id AS id, l.rank, trunc(l.points_total)::text AS ranked_total,
           trunc(t.points_trading + t.points_referral + t.points_quests)::text AS total
         FROM users.principals p
         LEFT JOIN reward.totals t ON t.principal_id = p.id
         LEFT JOIN reward.leaderboard l ON l.snapshot_id = {SNAPSHOT} AND l.public_id = p.public_id
         WHERE p.id = nullif(current_setting('app.principal_id', true), '')::uuid"
    );
    let statements = [
        Statement::new(LATEST, Vec::new()),
        Statement::new(ranked, page.params()),
        Statement::new(me, Vec::new()),
    ];
    let [snapshot, rows, me] = state.store.read_as(&caller, statements).await?;
    let snapshot = parse::<Snapshot>(&snapshot)?.pop().ok_or_else(|| {
        let status = axum::http::StatusCode::SERVICE_UNAVAILABLE;
        Problem::new(
            status,
            "leaderboard_unavailable",
            "The ranking is not built yet",
        )
    })?;
    let mut rows: Vec<Ranked> = parse(&rows)?;
    let me = parse::<Me>(&me)?
        .pop()
        .ok_or_else(|| Problem::not_found("No such account"))?;
    let next = page.cut(&mut rows);
    Ok(json!({
        "rows": rows,
        "size": PAGE,
        "nextCursor": next,
        "asOf": snapshot.at,
        "me": {
            "id": me.id,
            "rank": me.rank,
            "total": me.ranked_total.or(me.total).unwrap_or_else(|| "0".to_owned()),
            "listed": me.rank.is_some(),
        },
    }))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Referred {
    id: String,
    /// A referred user's name is theirs to show and is not readable here.
    #[serde(skip_deserializing)]
    handle: Option<String>,
    joined_at: u64,
    kind: String,
    points: String,
    earned_usd: String,
}

async fn referred(state: super::State, caller: Caller, page: Page) -> Result<Value, ReadError> {
    let statement = Statement::new(REFERRED, page.params());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let mut rows: Vec<Referred> = parse(&rows)?;
    let next = page.cut(&mut rows);
    Ok(json!({"rows": rows, "nextCursor": next}))
}

#[derive(Deserialize)]
struct Claim {
    id: String,
    at: u64,
    amount: String,
    caip2: String,
    vm: String,
    address: String,
    status: String,
    tx_hash: Option<String>,
}

/// The account's claims, newest first. Payment is shown as stored: `unknown` stays so until it can be proven.
async fn claims(state: super::State, caller: Caller, page: Page) -> Result<Value, ReadError> {
    let statement = Statement::new(CLAIMS, page.params());
    let [rows] = state.store.read_as(&caller, [statement]).await?;
    let mut rows: Vec<Claim> = parse(&rows)?;
    let next = page.cut(&mut rows);
    let rows = rows
        .iter()
        .map(|row| {
            let chain = chain_slug(&row.caip2)?;
            let family = if row.vm == "svm" { "solana" } else { "evm" };
            let hash = row.tx_hash.as_deref();
            Ok(json!({
                "id": row.id,
                "at": row.at,
                "amountUsd": row.amount,
                "chain": chain,
                "wallet": address::text(family, &row.address)?,
                "state": row.status,
                "txHash": hash.map(|hash| address::transaction(chain, hash)).transpose()?,
            }))
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    Ok(json!({"rows": rows, "nextCursor": next}))
}

pub(super) async fn list_leaderboard(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || Page::of(raw.as_deref(), PAGE);
    account::answer(state, &headers, "listLeaderboard", query, leaderboard).await
}

pub(super) async fn list_referred(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || Page::of(raw.as_deref(), PAGE);
    account::answer(state, &headers, "listReferred", query, referred).await
}

pub(super) async fn list_claims(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = || Page::of(raw.as_deref(), PAGE);
    account::answer(state, &headers, "listClaims", query, claims).await
}

const CODE: Shape = Shape::Closed(&[required(
    "code",
    Shape::Like(
        is_code,
        "From 3 to 24 letters and digits, with no space or sign",
    ),
)]);

#[derive(Deserialize)]
struct CodeClaim {
    code: String,
}

#[derive(Deserialize)]
struct Held {
    code: Option<String>,
    set: Option<i64>,
}

/// First come, first served. The code the account already holds, in any letter case, is answered as it is kept, and its
/// cooldown runs on.
async fn claim(
    state: &super::State,
    write: &mut Write,
    claim: CodeClaim,
) -> Result<Value, ReadError> {
    let now = unix_seconds()?;
    let own = "SELECT referral_code AS code, extract(epoch FROM code_set_at)::bigint AS set
      FROM users.principals WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid FOR UPDATE";
    let held: Option<Held> = write.first(own, Vec::new()).await?;
    let held = held.ok_or(ReadError::Unstated)?;
    let web = state.web.origin().ascii_serialization();
    let answer = |code: &str, until: Option<i64>| json!({"code": code, "link": format!("{web}/@{code}"), "changeableAt": until});
    let until = changeable(held.set, now);
    if let Some(code) = held
        .code
        .filter(|code| code.eq_ignore_ascii_case(&claim.code))
    {
        return Ok(answer(&code, until));
    }
    let refusals = [
        "The code can change once 30 days have passed",
        "That code is kept",
    ];
    claimable(write, "code", &claim.code, until, refusals).await?;
    let sql = "UPDATE users.principals SET referral_code = $1::text, code_set_at = to_timestamp($2::bigint)
      WHERE id = nullif(current_setting('app.principal_id', true), '')::uuid";
    let params = vec![claim.code.as_str().into(), Param::Integer(now)];
    write
        .take(sql, params, || {
            Problem::conflict("taken", "That code is taken")
        })
        .await?;
    Ok(answer(&claim.code, changeable(Some(now), now)))
}

pub(super) async fn claim_code(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "claimReferralCode",
        "post /v1/me/rewards/code",
        StatusCode::OK,
    );
    write::answer(state, sent, route, |_, sent| body::take(sent, &CODE), claim).await
}
