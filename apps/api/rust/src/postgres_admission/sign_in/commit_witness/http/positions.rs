//! Narrow in-process fixture only: one Base/Uniswap v3 Positions first page.
//! Shares the exact owner and session witnesses used by the guarded account read.
use super::{account_read::BoundRead, *};
use axum::http::Uri;
use owned_open_positions::{ReadPositions, read_open_positions};
use positions_wire::{Page, PoolMetadata, TokenRef, project_positions};
use sqlx::Row;

mod owned_open_positions;
mod positions_wire;

pub(in crate::postgres_admission::sign_in) async fn get_positions(
    pool: &PgPool,
    reader: &redis::Client,
    headers: &HeaderMap,
    uri: &Uri,
) -> Response {
    let mut scope = match BoundRead::begin(pool, reader, headers).await {
        Ok(scope) => scope,
        Err(refusal) => return refusal.response(),
    };
    if uri.query().is_some() {
        return problem(StatusCode::BAD_REQUEST, "fixture_first_page_only");
    }
    let Ok(page) = project(&mut scope.tx).await else {
        return unavailable();
    };
    if let Err(refusal) = scope.finish(pool, reader).await {
        return refusal.response();
    }
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(page),
    )
        .into_response()
}

struct MetadataRow {
    pool_id: String,
    base_id: String,
    quote_id: String,
    base_address: String,
    quote_address: String,
    base_symbol: String,
    quote_symbol: String,
    base_name: String,
    quote_name: String,
    base_decimals: i16,
    quote_decimals: i16,
    tick_spacing: i32,
}

impl sqlx::FromRow<'_, sqlx::postgres::PgRow> for MetadataRow {
    fn from_row(row: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            pool_id: row.try_get("pool_id")?,
            base_id: row.try_get("base_id")?,
            quote_id: row.try_get("quote_id")?,
            base_address: row.try_get("base_address")?,
            quote_address: row.try_get("quote_address")?,
            base_symbol: row.try_get("base_symbol")?,
            quote_symbol: row.try_get("quote_symbol")?,
            base_name: row.try_get("base_name")?,
            quote_name: row.try_get("quote_name")?,
            base_decimals: row.try_get("base_decimals")?,
            quote_decimals: row.try_get("quote_decimals")?,
            tick_spacing: row.try_get("tick_spacing")?,
        })
    }
}

impl TryFrom<MetadataRow> for PoolMetadata {
    type Error = SignInRefusal;

    fn try_from(m: MetadataRow) -> Result<Self, Self::Error> {
        Ok(Self {
            pool_id: m.pool_id,
            base_token_id: m.base_id,
            quote_token_id: m.quote_id,
            base: TokenRef {
                chain: "base",
                address: format!("0x{}", m.base_address),
                symbol: m.base_symbol,
                name: m.base_name,
                logo: None,
                decimals: u8::try_from(m.base_decimals).map_err(|_| SignInRefusal::Unavailable)?,
            },
            quote: TokenRef {
                chain: "base",
                address: format!("0x{}", m.quote_address),
                symbol: m.quote_symbol,
                name: m.quote_name,
                logo: None,
                decimals: u8::try_from(m.quote_decimals).map_err(|_| SignInRefusal::Unavailable)?,
            },
            tick_spacing: u32::try_from(m.tick_spacing).map_err(|_| SignInRefusal::Unavailable)?,
        })
    }
}

async fn project(tx: &mut Transaction<'static, Postgres>) -> Result<Page, SignInRefusal> {
    let active: bool = sqlx::query_scalar(
        "SELECT current_setting('transaction_read_only')='on'
          AND current_setting('transaction_isolation')='repeatable read'
          AND count(*)=3 AND bool_and(relrowsecurity AND relforcerowsecurity AND row_security_active(oid))
         FROM pg_class WHERE oid IN
           ('wallet.wallets'::regclass,'portfolio.holdings'::regclass,'portfolio.valuations'::regclass)",
    )
    .fetch_one(&mut **tx)
    .await
    .map_err(db_unavailable)?;
    if !active {
        return Err(SignInRefusal::Unavailable);
    }
    let snapshot: i64 =
        sqlx::query_scalar("SELECT floor(extract(epoch FROM transaction_timestamp()))::bigint")
            .fetch_one(&mut **tx)
            .await
            .map_err(db_unavailable)?;
    let result = read_open_positions(tx, None, 40).await;
    let ReadPositions::Ready { rows, .. } = &result else {
        return Err(SignInRefusal::Unavailable);
    };
    let ids: Vec<String> = rows.iter().map(|row| row.pool_id.clone()).collect();
    let metadata: Vec<PoolMetadata> = sqlx::query_as::<_, MetadataRow>(
        "SELECT p.pool_id::text, b.token_id::text AS base_id, q.token_id::text AS quote_id,
                encode(b.address,'hex') AS base_address, encode(q.address,'hex') AS quote_address,
                b.symbol AS base_symbol, q.symbol AS quote_symbol, b.name AS base_name, q.name AS quote_name,
                b.decimals AS base_decimals, q.decimals AS quote_decimals, p.tick_spacing
         FROM market.pools p
         JOIN network.chains ch ON ch.chain_no=p.chain_no AND ch.enabled AND ch.caip2='eip155:8453'
         JOIN market.pool_cards card ON card.pool_id=p.pool_id
         JOIN asset.tokens b ON b.chain_no=p.chain_no AND b.token_id=card.base_token_id
         JOIN asset.tokens q ON q.chain_no=p.chain_no AND q.token_id=card.quote_token_id
         WHERE p.pool_id::text=ANY($1)
           AND b.address IS NOT NULL AND q.address IS NOT NULL
           AND b.symbol IS NOT NULL AND q.symbol IS NOT NULL
           AND b.name IS NOT NULL AND q.name IS NOT NULL AND p.tick_spacing IS NOT NULL
           AND b.logo_url IS NULL AND q.logo_url IS NULL",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(db_unavailable)?
    .into_iter()
    .map(PoolMetadata::try_from)
    .collect::<Result<_, _>>()?;
    let snapshot = u64::try_from(snapshot).map_err(|_| SignInRefusal::Unavailable)?;
    // Twenty percent is the fixed near-edge threshold for this isolated fixture,
    // not a product setting or a claim about every deployment.
    project_positions(result, &metadata, snapshot, 20).map_err(|_| SignInRefusal::Unavailable)
}
