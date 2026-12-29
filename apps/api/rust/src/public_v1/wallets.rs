//! `GET /v1/me/wallets` and `GET /v1/me/wallets/{id}/approvals`: what each wallet of the account holds, from the
//! balances the worker stored, and what may spend it.
use std::collections::HashMap;

use axum::{
    extract::{Path, RawQuery, State, rejection::PathRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use invictus_carbon_events::{Int, Ratio};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    ReadError,
    account::{self, Caller, Page},
    address,
    body::{self, Rule, Shape, optional, required},
    card::{self, StoredToken, TokenRef},
    chain_slug,
    http::Problem,
    input::Input,
    measurement::{Freshness, Measured, nonnegative_integer, unavailable},
    path::{Parts, given},
    ratio,
    step_up::{PUBLIC_ID, spend_import},
    store::{Param, Statement, parse},
    unix_seconds,
    vendor::VendorWallet,
    write::{self, Route, Sent, Write, both},
};

const LISTED: i64 = 20;
const USD_PLACES: usize = 6;

/// The account's own signing wallets, the oldest first.
pub(super) fn stored(limit: i64) -> Statement {
    let sql = "SELECT id, vm, encode(address, 'hex') AS address, kind, label, privy_wallet_id
      FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch' ORDER BY created_at, id LIMIT $1::bigint";
    Statement::new(sql, vec![Param::Integer(limit)])
}

#[derive(Deserialize)]
pub(super) struct Stored {
    id: String,
    vm: String,
    address: String,
    kind: String,
    label: Option<String>,
    privy_wallet_id: Option<String>,
}

fn family(vm: &str) -> Result<&'static str, ReadError> {
    match vm {
        "evm" => Ok("evm"),
        "svm" => Ok("solana"),
        _ => Err(ReadError::InvalidOutput),
    }
}

/// A stored wallet as the wire names it: `evm:0x…` or `solana:base58`.
pub(super) fn reference(vm: &str, hex: &str) -> Result<String, ReadError> {
    let family = family(vm)?;
    Ok(format!("{family}:{}", address::text(family, hex)?))
}

/// An address is ASCII, so it is cut by bytes.
fn short(address: &str) -> String {
    if address.len() > 12 {
        format!("{}…{}", &address[..6], &address[address.len() - 4..])
    } else {
        address.to_owned()
    }
}

/// A wallet's label, or its shortened address without one.
pub(super) fn name(label: Option<&str>, vm: &str, hex: &str) -> Result<String, ReadError> {
    match label {
        Some(label) => Ok(label.to_owned()),
        None => Ok(short(&address::text(family(vm)?, hex)?)),
    }
}

impl Stored {
    /// The wallet as the account shows it, an unnamed one by its shortened address.
    pub(super) fn wire(&self) -> Result<Value, ReadError> {
        let family = family(&self.vm)?;
        let address = address::text(family, &self.address)?;
        let is_linked = self.kind == "linked";
        Ok(json!({
            "id": format!("{family}:{address}"),
            "family": family,
            "kind": if is_linked { "linked" } else { "embedded" },
            "name": name(self.label.as_deref(), &self.vm, &self.address)?,
            "privyWalletId": self.privy_wallet_id.as_ref().filter(|_| !is_linked),
            "address": address,
        }))
    }
}

/// A token's columns and price, as both reads name them.
#[derive(Deserialize)]
struct Priced {
    caip2: String,
    token_address: Option<String>,
    symbol: Option<String>,
    name: Option<String>,
    logo: Option<String>,
    decimals: Option<u8>,
    price: Option<String>,
    state: Option<String>,
    reason: Option<String>,
    at: Option<i64>,
}

const PRICED: &str =
    "ch.caip2, encode(t.address, 'hex') AS token_address, t.symbol, t.name, t.logo_url AS logo,
  t.decimals, p.price_usd::text AS price, p.state, p.reason";

impl Priced {
    /// The token, or `None` when it lacks what the wire needs to name it.
    fn token(&self) -> Result<Option<(TokenRef, u8)>, ReadError> {
        let token = StoredToken {
            address: self.token_address.as_deref(),
            symbol: self.symbol.as_deref(),
            name: self.name.as_deref(),
            logo: self.logo.as_deref(),
            decimals: self.decimals,
        };
        Ok(token.wire(chain_slug(&self.caip2)?)?.zip(self.decimals))
    }

    fn price(&self, fresh: Freshness) -> Result<Measured<String>, ReadError> {
        let (price, state) = (self.price.as_deref(), self.state.as_deref());
        card::price(price, self.at, state, self.reason.as_deref(), fresh)
    }
}

/// What an amount is worth, exactly, with the state of its price: unvalued, never zero, when the price is not usable.
type Worth = Measured<Ratio>;

fn worth(amount: &Int, decimals: u8, price: Measured<String>) -> Result<Worth, ReadError> {
    let tokens = ratio::tokens(amount, decimals)?;
    price.map(|price| Ok(ratio::multiply(&tokens, &ratio::read(&price)?)))
}

/// The sum: as old as the oldest part and as stale as the stalest. One unvalued part leaves it unvalued.
fn sum<'a>(parts: impl IntoIterator<Item = &'a Worth>, now: u64) -> Result<Worth, ReadError> {
    let mut total = ratio::read("0")?;
    let mut oldest = now;
    let mut is_stale = false;
    for part in parts {
        let (value, at) = match part {
            Measured::Exact { value, observed_at } => (value, *observed_at),
            Measured::Stale { value, observed_at } => {
                is_stale = true;
                (value, *observed_at)
            }
            Measured::Unavailable { reason } => return unavailable(reason),
        };
        total = ratio::add(&total, value);
        oldest = oldest.min(at);
    }
    let (value, observed_at) = (total, oldest);
    Ok(if is_stale {
        Measured::Stale { value, observed_at }
    } else {
        Measured::Exact { value, observed_at }
    })
}

fn usd(worth: Worth) -> Result<Measured<String>, ReadError> {
    worth.map(|worth| ratio::write(&worth, USD_PLACES))
}

/// `part` of `whole` in percent; `None` when either is unvalued or the whole is nothing.
fn share(part: &Worth, whole: &Worth) -> Result<Option<String>, ReadError> {
    let value = |worth: &Worth| match worth {
        Measured::Exact { value, .. } | Measured::Stale { value, .. } => Some(value.clone()),
        Measured::Unavailable { .. } => None,
    };
    let (Some(part), Some(whole)) = (value(part), value(whole)) else {
        return Ok(None);
    };
    if ratio::is_zero(&whole) {
        return Ok(None);
    }
    let percent = ratio::percent(
        part.numerator * whole.denominator,
        part.denominator * whole.numerator,
    )?;
    ratio::write(&percent, 2).map(Some)
}

/// The registry's tokens each listed wallet holds, the largest value first, a hundred to a wallet. What is held for an
/// operation in flight is the sum of its open reservations. A price is as old as the older of it and the balance.
fn holdings() -> Statement {
    let sql = format!(
        "SELECT * FROM (
  SELECT b.wallet_id, {PRICED}, t.issuance, b.amount::text AS amount, coalesce(r.reserved, 0)::text AS reserved,
         extract(epoch FROM least(p.observed_at, b.observed_at))::bigint AS at,
         row_number() OVER (PARTITION BY b.wallet_id
           ORDER BY b.amount * p.price_usd / 10::numeric ^ t.decimals DESC NULLS LAST, t.token_id) AS rank
  FROM portfolio.balances b
  JOIN asset.tokens t ON t.token_id = b.token_id
  JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
  LEFT JOIN asset.prices p ON p.token_id = b.token_id
  LEFT JOIN LATERAL (
    SELECT sum(x.amount) AS reserved FROM execution.reservations x
    WHERE x.wallet_id = b.wallet_id AND x.token_id = b.token_id AND x.released_at IS NULL) r ON true
  WHERE b.wallet_id IN (SELECT id FROM wallet.wallets WHERE removed_at IS NULL AND kind <> 'watch'
      ORDER BY created_at, id LIMIT $1::bigint)
    AND b.amount > 0 AND (t.standard = 'native' OR t.trust_tier = 'trusted')
    AND t.symbol IS NOT NULL AND t.name IS NOT NULL AND t.decimals IS NOT NULL) held
WHERE rank <= 100 ORDER BY wallet_id, rank"
    );
    Statement::new(sql, vec![Param::Integer(LISTED)])
}

#[derive(Deserialize)]
struct Holding {
    wallet_id: String,
    #[serde(flatten)]
    priced: Priced,
    issuance: Option<String>,
    amount: String,
    reserved: String,
}

impl Holding {
    fn wire(&self, fresh: Freshness) -> Result<Option<(Value, Worth)>, ReadError> {
        let Some((token, decimals)) = self.priced.token()? else {
            return Ok(None);
        };
        let (amount, reserved) = (ratio::units(&self.amount)?, ratio::integer(&self.reserved)?);
        let worth = worth(&amount, decimals, self.priced.price(fresh)?)?;
        let available = if amount > reserved {
            amount - reserved
        } else {
            Int::ZERO
        };
        let shown = json!({
            "token": token,
            "issuance": self.issuance,
            "amount": self.amount,
            "reserved": self.reserved,
            "available": available.to_string(),
            // No operation moves tokens between chains yet, so nothing is on its way to a wallet.
            "inTransit": "0",
            "priceUsd": self.priced.price(fresh)?,
        });
        Ok(Some((shown, worth)))
    }
}

/// `row` with its worth and its part of `whole`.
fn valued(mut row: Value, worth: Worth, whole: &Worth) -> Result<Value, ReadError> {
    row["percent"] = json!(share(&worth, whole)?);
    row["valueUsd"] = json!(usd(worth)?);
    Ok(row)
}

async fn list(state: super::State, caller: Caller, (): ()) -> Result<Value, ReadError> {
    let statements = [stored(LISTED), holdings()];
    let [wallets, held] = state.store.read_as(&caller, statements).await?;
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, state.settings.now().market.stale_after_seconds)?;
    let mut holdings: HashMap<String, Vec<(Value, Worth)>> = HashMap::new();
    for row in parse::<Holding>(&held)? {
        if let Some(holding) = row.wire(fresh)? {
            holdings.entry(row.wallet_id).or_default().push(holding);
        }
    }
    let shown = parse::<Stored>(&wallets)?
        .iter()
        .map(|wallet| {
            let held = holdings.remove(&wallet.id).unwrap_or_default();
            let whole = sum(held.iter().map(|(_, worth)| worth), fresh.now)?;
            let held = held
                .into_iter()
                .map(|(row, worth)| valued(row, worth, &whole))
                .collect::<Result<Vec<_>, _>>()?;
            let mut shown = wallet.wire()?;
            // Only the account itself names a wallet's id at the vendor.
            shown
                .as_object_mut()
                .map(|fields| fields.remove("privyWalletId"));
            shown["holdings"] = held.into();
            Ok((shown, whole))
        })
        .collect::<Result<Vec<_>, ReadError>>()?;
    let total = sum(shown.iter().map(|(_, worth)| worth), fresh.now)?;
    let wallets = shown
        .into_iter()
        .map(|(row, worth)| valued(row, worth, &total))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"totalUsd": usd(total)?, "wallets": wallets, "asOf": now}))
}

pub(super) async fn list_wallets(
    State(state): State<super::State>,
    headers: HeaderMap,
) -> Response {
    account::answer(state, &headers, "listWallets", || Ok(()), list).await
}

struct Asked {
    /// The wallet's vm and address bytes; `None` for an address its family does not allow.
    key: Option<(&'static str, Vec<u8>)>,
    chain: Option<&'static str>,
    page: Page,
}

fn is_reference(text: &str) -> bool {
    text.split_once(':').is_some_and(|(family, address)| {
        matches!(family, "evm" | "solana")
            && (1..=57).contains(&address.len())
            && address.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}

fn key(reference: &str) -> Option<(&'static str, Vec<u8>)> {
    match reference.split_once(':')? {
        ("evm", text) => Some(("evm", address::evm(text, &[20])?)),
        (_, text) => Some(("svm", address::account(text)?)),
    }
}

fn parse_asked(
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    raw: Option<&str>,
) -> Result<Asked, Problem> {
    let mut wallet = Input::path(given(path)?);
    let id = wallet.matching("id", is_reference, "not a wallet reference");
    let mut query = Input::query(raw)?;
    let chain = query.some_chain();
    let cursor = query.text("cursor", 1, 64, None);
    let limit = query.integer("limit", 1, 100, 50);
    match (wallet.finish(), query.finish()) {
        (Err(first), Err(second)) => return Err(first.and(second)),
        (Err(problem), _) | (_, Err(problem)) => return Err(problem),
        _ => {}
    }
    Ok(Asked {
        key: id.as_deref().and_then(key),
        chain,
        page: Page::new(cursor.as_deref(), limit)?,
    })
}

const OWN: &str = "SELECT id FROM wallet.wallets
  WHERE vm = $1::text AND address = $2::bytea AND removed_at IS NULL AND kind <> 'watch'";

#[derive(Deserialize)]
struct Allowance {
    #[serde(flatten)]
    priced: Priced,
    spender: String,
    via: String,
    allowance: String,
    expires: Option<i64>,
    since: i64,
    reachable: Option<String>,
}

impl Allowance {
    /// An allowance of half of what its kind can hold is no practical limit.
    fn is_unlimited(&self) -> Result<bool, ReadError> {
        let bits = match self.via.as_str() {
            "direct" => 256,
            "permit2" => 160,
            "spl-delegate" => 64,
            _ => return Err(ReadError::InvalidOutput),
        };
        Ok(ratio::units(&self.allowance)? >= Int::from(2).pow(bits - 1))
    }

    fn wire(&self, fresh: Freshness) -> Result<Option<Value>, ReadError> {
        let Some((token, decimals)) = self.priced.token()? else {
            return Ok(None);
        };
        let at_risk = match &self.reachable {
            None => unavailable("no balance yet")?,
            Some(amount) => usd(worth(
                &ratio::units(amount)?,
                decimals,
                self.priced.price(fresh)?,
            )?)?,
        };
        Ok(Some(json!({
            "chain": token.chain,
            "spender": {"address": address::text(token.chain, &self.spender)?, "label": null},
            "token": token,
            "via": self.via,
            "allowance": self.allowance,
            "unlimited": self.is_unlimited()?,
            "expiresAt": self.expires.map(nonnegative_integer).transpose()?,
            "valueAtRiskUsd": at_risk,
            "since": nonnegative_integer(self.since)?,
        })))
    }
}

/// Nonzero, unexpired approvals the indexer read, the largest value at risk first. What a spender could take is the
/// allowance up to what the wallet holds, at the token's price.
async fn approvals(state: super::State, caller: Caller, asked: Asked) -> Result<Value, ReadError> {
    let missing = || Problem::not_found("Not found");
    let (vm, address) = asked.key.ok_or_else(missing)?;
    let wallet = || vec![vm.into(), Param::Bytes(Some(address.clone()))];
    let sql = format!(
        "SELECT {PRICED}, extract(epoch FROM p.observed_at)::bigint AS at, encode(a.spender, 'hex') AS spender, a.via,
  a.amount::text AS allowance, extract(epoch FROM a.expires_at)::bigint AS expires,
  extract(epoch FROM a.observed_at)::bigint AS since, r.reachable::text AS reachable
FROM portfolio.approvals a
JOIN asset.tokens t ON t.token_id = a.token_id
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN portfolio.balances b ON b.wallet_id = a.wallet_id AND b.token_id = a.token_id
LEFT JOIN asset.prices p ON p.token_id = a.token_id
CROSS JOIN LATERAL (SELECT CASE WHEN b.amount IS NOT NULL THEN least(a.amount, b.amount) END AS reachable) r
WHERE a.wallet_id = ({OWN}) AND a.amount > 0 AND ($3::text IS NULL OR ch.caip2 = $3::text)
  AND (a.expires_at IS NULL OR a.expires_at > now())
ORDER BY r.reachable * p.price_usd / 10::numeric ^ t.decimals DESC NULLS LAST, a.token_id, a.spender, a.via
LIMIT $4::bigint OFFSET $5::bigint"
    );
    let chain = vec![Param::Text(asked.chain.map(str::to_owned))];
    let params = [wallet(), chain, asked.page.params()].concat();
    let statements = [Statement::new(OWN, wallet()), Statement::new(sql, params)];
    let [own, rows] = state.store.read_as(&caller, statements).await?;
    if own.is_empty() {
        return Err(missing().into());
    }
    let mut rows: Vec<Allowance> = parse(&rows)?;
    let next = asked.page.cut(&mut rows);
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, state.settings.now().market.stale_after_seconds)?;
    let items = rows
        .iter()
        .filter_map(|row| row.wire(fresh).transpose())
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"items": items, "nextCursor": next, "asOf": now}))
}

pub(super) async fn list_approvals(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let asked = || parse_asked(path, raw.as_deref());
    account::answer(state, &headers, "listApprovals", asked, approvals).await
}

const NAME: Shape = Shape::Closed(&[required("name", Shape::Text(1, 40))]);

#[derive(Deserialize)]
struct Named {
    name: String,
}

/// The path's wallet: its family and address, none where the reference names no address.
struct Key(Option<(&'static str, Vec<u8>)>);

fn parse_key(path: Parts) -> Result<Key, Problem> {
    let mut input = Input::path(given(path)?);
    let wallet = input.matching("id", is_reference, "not a wallet reference");
    input.finish()?;
    Ok(Key(wallet.and_then(|wallet| key(&wallet))))
}

/// Another account's wallet is answered like one that does not exist.
async fn rename(
    _: &super::State,
    write: &mut Write,
    (Key(key), named): (Key, Named),
) -> Result<Value, ReadError> {
    let missing = || Problem::not_found("Not found");
    let (vm, address) = key.ok_or_else(missing)?;
    let sql = "UPDATE wallet.wallets SET label = $3::text
      WHERE vm = $1::text AND address = $2::bytea AND removed_at IS NULL AND kind <> 'watch'
      RETURNING id, vm, encode(address, 'hex') AS address, kind, label, privy_wallet_id";
    let params = vec![
        vm.into(),
        Param::Bytes(Some(address)),
        named.name.as_str().into(),
    ];
    let row: Option<Stored> = write.first(sql, params).await?;
    row.ok_or_else(missing)?.wire()
}

pub(super) async fn rename_wallet(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("renameWallet", "patch /v1/me/wallets/{id}", StatusCode::OK);
    let parse = |path, sent: Option<&Value>| both(parse_key(path), body::take(sent, &NAME));
    write::answer(state, sent, route, parse, rename).await
}

const CREATE: Shape = Shape::Ruled(
    &Shape::Closed(&[
        required("family", Shape::Choice(&["evm", "solana"])),
        required("name", Shape::Text(1, 40)),
        required("privyWalletId", Shape::Text(1, 128)),
        required("origin", Shape::Choice(&["created", "imported"])),
        optional("stepUpId", PUBLIC_ID),
    ]),
    &[Rule {
        holds: |body| body["origin"] != "imported" || body.get("stepUpId").is_some(),
        field: "stepUpId",
        message: "an import needs a step-up",
    }],
);
const HELD: &str = "
SELECT id, vm, encode(address, 'hex') AS address, kind, label, privy_wallet_id FROM wallet.wallets
WHERE privy_wallet_id = $1::text AND removed_at IS NULL";
/// A wallet that was removed comes back under its key; one that is live is left as it is, and answers as made.
const REGISTER: &str = "
INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin, privy_wallet_id, label)
VALUES ($1::text::uuid, $2::text, $3::bytea, $4::text, $5::text, $6::text, $7::text)
ON CONFLICT (privy_wallet_id) DO UPDATE
  SET removed_at = NULL, label = EXCLUDED.label, kind = EXCLUDED.kind, origin = EXCLUDED.origin
  WHERE wallet.wallets.removed_at IS NOT NULL
RETURNING id, vm, encode(address, 'hex') AS address, kind, label, privy_wallet_id";
/// The worker backfills the wallet's history from it.
const ANNOUNCE: &str = "
INSERT INTO system.outbox (topic, key, payload) VALUES ('wallet.added', $1::text, $2::text::jsonb)";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Create {
    family: String,
    name: String,
    privy_wallet_id: String,
    step_up_id: Option<String>,
}

/// Whether the account holds the wallet already, and the vendor's user whose it must be.
async fn known(write: &mut Write, asked: &Create) -> Result<(bool, Option<String>), ReadError> {
    let held: Option<Stored> = write
        .first(HELD, vec![asked.privy_wallet_id.as_str().into()])
        .await?;
    Ok((held.is_some(), write.vendor_user().await?))
}

/// The wallet as the vendor states it, when it is one of the user's and of the family asked for.
async fn ask(
    state: &super::State,
    asked: &Create,
    (is_held, user): (bool, Option<String>),
) -> Result<Option<VendorWallet>, ReadError> {
    let away = || {
        let title = "Registering a wallet is not available";
        Problem::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "wallets_unavailable",
            title,
        )
        .retry_after(30)
    };
    let accounts = state.accounts.as_ref();
    let directory = accounts
        .and_then(|accounts| accounts.vendor.wallets.as_ref())
        .ok_or_else(away)?;
    let Some(user) = user.filter(|_| !is_held) else {
        return Ok(None);
    };
    let wallets = directory.of(&user).await.map_err(|_| away())?;
    Ok(wallets
        .into_iter()
        .find(|wallet| wallet.id == asked.privy_wallet_id && wallet.family.name() == asked.family))
}

/// Registers a wallet the vendor itself says is the account's. One already registered is answered as it was made, and
/// is not announced again.
async fn create(
    _: &super::State,
    write: &mut Write,
    asked: Create,
    vendor: Option<VendorWallet>,
) -> Result<Value, ReadError> {
    let id = asked.privy_wallet_id.as_str();
    let held: Option<Stored> = write.first(HELD, vec![id.into()]).await?;
    if let Some(held) = held {
        return held.wire();
    }
    let reference = |wallet: &VendorWallet| format!("{}:{}", wallet.family.name(), wallet.address);
    let named = vendor.and_then(|wallet| {
        let reference = reference(&wallet);
        key(&reference).map(|key| (wallet.is_created, reference, key))
    });
    let (is_created, reference, (vm, address)) = named.ok_or_else(|| {
        Problem::forbidden(
            "wallet_not_owned",
            "This wallet is not the account’s at Privy",
        )
    })?;
    #[derive(Deserialize)]
    struct Before {
        origin: Option<String>,
    }
    let before = "SELECT origin FROM wallet.wallets WHERE privy_wallet_id = $1::text FOR UPDATE";
    let before: Option<Before> = write.first(before, vec![id.into()]).await?;
    // That it is the user's says nothing of who has seen its key: an import stays one, and so is what is unknown.
    let was_imported = before.is_some_and(|row| row.origin.as_deref() == Some("imported"));
    let (kind, origin) = if is_created && !was_imported {
        ("embedded", "created")
    } else {
        spend_import(write, asked.step_up_id.as_deref(), id).await?;
        ("imported", "imported")
    };
    let params = vec![
        write.caller.principal.as_str().into(),
        vm.into(),
        Param::Bytes(Some(address)),
        kind.into(),
        origin.into(),
        id.into(),
        asked.name.as_str().into(),
    ];
    let taken = || Problem::conflict("wallet_taken", "This wallet is already registered");
    let made: Option<Stored> = match write.offer(REGISTER, params).await? {
        Ok(made) => made,
        Err(state) => {
            return Err(match state.as_str() {
                // Held by another account: its row cannot be seen, only run into.
                "23505" | "42501" => taken().into(),
                "23514" => {
                    Problem::conflict("wallet_limit", "At most five wallets per family").into()
                }
                _ => ReadError::Unavailable,
            });
        }
    };
    let Some(made) = made else {
        // Registered since it was looked for, by a copy of this write under another key.
        let held: Option<Stored> = write.first(HELD, vec![id.into()]).await?;
        return held.ok_or_else(taken)?.wire();
    };
    let added = json!({"type": "wallet.added", "v": 1, "wallet": reference});
    let params = vec![
        reference.as_str().into(),
        Param::Text(Some(added.to_string())),
    ];
    write.run(ANNOUNCE, params).await?;
    made.wire()
}

pub(super) async fn create_wallet(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new("createWallet", "post /v1/me/wallets", StatusCode::CREATED);
    let parse = |_, sent: Option<&Value>| body::take(sent, &CREATE);
    write::answer_after(state, sent, route, parse, known, ask, create).await
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

/// The operation that holds the wallet's nonce on a chain.
#[derive(Deserialize)]
struct Busy {
    public_id: String,
    caip2: String,
    vm: String,
    address: String,
}

/// Stops showing a wallet; its history stays. One an operation in flight holds is refused.
async fn remove(_: &super::State, write: &mut Write, Key(key): Key) -> Result<Value, ReadError> {
    let missing = || Problem::not_found("Not found");
    let (vm, address) = key.ok_or_else(missing)?;
    let lock = "SELECT id FROM wallet.wallets
      WHERE vm = $1::text AND address = $2::bytea AND removed_at IS NULL AND kind <> 'watch' FOR UPDATE";
    let params = vec![vm.into(), Param::Bytes(Some(address))];
    let wallet: Option<Id> = write.first(lock, params).await?;
    let Id { id } = wallet.ok_or_else(missing)?;
    let busy = "SELECT o.public_id, ch.caip2, w.vm, encode(w.address, 'hex') AS address
      FROM execution.nonces n
      JOIN execution.operations o ON o.id = n.locked_by_operation_id AND o.principal_id = n.principal_id
      JOIN network.chains ch ON ch.chain_no = n.chain_no
      JOIN wallet.wallets w ON w.id = n.wallet_id
      WHERE n.wallet_id = $1::text::uuid AND n.locked_until > now() ORDER BY n.locked_until DESC LIMIT 1";
    let busy: Option<Busy> = write.first(busy, vec![id.as_str().into()]).await?;
    if let Some(busy) = busy {
        let title = "An operation in flight holds this wallet";
        return Err(Problem::conflict("wallet_busy", title)
            .with("operationId", busy.public_id)
            .with("wallet", reference(&busy.vm, &busy.address)?)
            .with("chain", chain_slug(&busy.caip2)?)
            .into());
    }
    let sql = "UPDATE wallet.wallets SET removed_at = now() WHERE id = $1::text::uuid";
    write.run(sql, vec![id.as_str().into()]).await?;
    write.audit("wallet_remove", Some(&id), json!({})).await?;
    Ok(Value::Null)
}

pub(super) async fn remove_wallet(State(state): State<super::State>, sent: Sent) -> Response {
    let route = Route::new(
        "removeWallet",
        "delete /v1/me/wallets/{id}",
        StatusCode::NO_CONTENT,
    );
    write::answer(state, sent, route, |path, _| parse_key(path), remove).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exact(value: &str, observed_at: u64) -> Worth {
        Measured::Exact {
            value: ratio::read(value).unwrap(),
            observed_at,
        }
    }

    #[test]
    fn a_sum_is_as_old_and_as_stale_as_its_worst_part() {
        let stale = Measured::Stale {
            value: ratio::read("0.25").unwrap(),
            observed_at: 3,
        };
        let total = sum([&exact("0.5", 5), &stale, &exact("1", 9)], 10).unwrap();
        assert!(matches!(&total, Measured::Stale { observed_at: 3, .. }));
        assert_eq!(share(&stale, &total).unwrap().as_deref(), Some("14.28"));
        assert_eq!(
            serde_json::to_value(usd(total).unwrap()).unwrap()["value"],
            "1.750000"
        );
        let unvalued = unavailable("no price yet").unwrap();
        let total = sum([&exact("1", 5), &unvalued], 10).unwrap();
        assert!(matches!(&total, Measured::Unavailable { reason } if reason == "no price yet"));
        assert_eq!(share(&exact("1", 5), &total).unwrap(), None);
        let nothing = sum([], 10).unwrap();
        assert!(matches!(
            &nothing,
            Measured::Exact {
                observed_at: 10,
                ..
            }
        ));
        assert_eq!(share(&nothing, &nothing).unwrap(), None);
    }

    #[test]
    fn a_wallet_is_named_by_its_family_and_address() {
        let evm = format!("evm:0x{}", "aB".repeat(20));
        assert_eq!(key(&evm), Some(("evm", vec![0xab; 20])));
        let solana = reference("svm", &"ab".repeat(32)).unwrap();
        assert_eq!(key(&solana), Some(("svm", vec![0xab; 32])));
        assert!(is_reference(&evm) && is_reference(&solana));
        for bad in ["evm:", "evm", "btc:abc", "evm:0x1:2", "evm:é"] {
            assert!(!is_reference(bad), "{bad}");
        }
        assert_eq!(key("evm:abc"), None);
        assert_eq!(
            short("0xabababababababababababababababababababab"),
            "0xabab…abab"
        );
    }
}
