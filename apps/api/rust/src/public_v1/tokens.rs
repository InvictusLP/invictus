use std::collections::BTreeSet;

use axum::{extract, response::Response};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use super::{
    ReadError, State, Store, answer, chain_id,
    measurement::{Freshness, Measured, bounded_text, decimal, nonnegative_integer, unavailable},
    read_transaction, unix_seconds,
};

const READ: &str = include_str!("tokens.sql");
const REQUIRE_NATIVE: &str = "
SELECT EXISTS (
    SELECT 1 FROM asset.tokens t JOIN network.chains ch USING (chain_no)
    WHERE ch.caip2=$1 AND ch.enabled AND t.standard='native' AND t.address IS NULL
        AND char_length(t.symbol) BETWEEN 1 AND 64 AND char_length(t.name) BETWEEN 1 AND 128
        AND t.decimals BETWEEN 0 AND 36
)";
const REFUSE_FILTERING: &str = "SET LOCAL row_security = off";
const MARKET_STALE_SECONDS: u64 = 900; // Pinned api.market settings default, same as pool measurements.

#[derive(Debug)]
struct Query {
    slug: &'static str,
    chain: &'static str,
    containing: Option<String>,
    hex_prefix: Option<String>,
    limit: i64,
    mint: Option<Vec<u8>>,
}

fn parse_query(raw: Option<String>) -> Result<Query, ReadError> {
    let raw = raw.as_deref().unwrap_or_default();
    if raw.len() > 4096 {
        return Err(ReadError::InvalidTokenQuery);
    }
    let mut slug = None;
    let mut search = None;
    let mut limit = 50;
    let mut seen = BTreeSet::new();
    for (name, value) in url::form_urlencoded::parse(raw.as_bytes()) {
        if !seen.insert(name.to_string()) {
            return Err(ReadError::InvalidTokenQuery);
        }
        match name.as_ref() {
            "chain" => slug = Some(value.into_owned()),
            "q" if value.encode_utf16().count() <= 80 && !value.contains('\0') => {
                search = Some(value.into_owned())
            }
            "limit" => {
                limit = value
                    .parse()
                    .ok()
                    .filter(|n| (1..=100).contains(n))
                    .ok_or(ReadError::InvalidTokenQuery)?
            }
            "q" => return Err(ReadError::InvalidTokenQuery),
            _ => {} // The incumbent Zod object strips unknown keys.
        }
    }
    let selected = slug.ok_or(ReadError::InvalidTokenQuery)?;
    let chain = chain_id(&selected).ok_or(ReadError::InvalidTokenQuery)?;
    let slug = super::CHAINS
        .iter()
        .find_map(|&(slug, id)| (id == chain).then_some(slug))
        .ok_or(ReadError::InvalidTokenQuery)?;
    let search: String = search
        .as_deref()
        .unwrap_or_default()
        .trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
        .nfkc()
        .collect();
    let containing = (!search.is_empty()).then(|| {
        let mut escaped = String::from("%");
        for ch in search.chars() {
            if matches!(ch, '\\' | '%' | '_') {
                escaped.push('\\');
            }
            escaped.push(ch);
        }
        escaped.push('%');
        escaped
    });
    let lowered = search.to_lowercase();
    let prefix = lowered.strip_prefix("0x").unwrap_or(&lowered);
    let hex_prefix = (!prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| format!("{prefix}%"));
    let mint = if slug == "solana" {
        bs58::decode(&search)
            .into_vec()
            .ok()
            .filter(|value| value.len() == 32)
    } else {
        None
    };
    Ok(Query {
        slug,
        chain,
        containing,
        hex_prefix,
        limit,
        mint,
    })
}

#[derive(Deserialize)]
struct Row {
    address: Option<String>,
    symbol: String,
    name: String,
    logo: Option<String>,
    decimals: u8,
    standard: String,
    group_class: Option<String>,
    price: Option<String>,
    state: Option<String>,
    reason: Option<String>,
    observed: Option<i64>,
    future: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListedToken {
    chain: &'static str,
    address: Option<String>,
    symbol: String,
    name: String,
    logo: Option<String>,
    decimals: u8,
    tier: &'static str,
    price_usd: Measured<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TokenList {
    chain: &'static str,
    tokens: Vec<ListedToken>,
    as_of: u64,
}

fn lowercase_hex(text: &str, length: usize) -> bool {
    text.len() == length
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn token_address(hex: &str, solana: bool) -> Result<String, ReadError> {
    if !lowercase_hex(hex, if solana { 64 } else { 40 }) {
        return Err(ReadError::InvalidOutput);
    }
    if !solana {
        return Ok(format!("0x{hex}"));
    }
    let mint = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| ReadError::InvalidOutput)?;
    Ok(bs58::encode(mint).into_string())
}

impl Row {
    fn project(self, rank: &'static str, fresh: Freshness) -> Result<ListedToken, ReadError> {
        bounded_text(&self.symbol, 64)?;
        bounded_text(&self.name, 128)?;
        if self.decimals > 36 || (self.standard == "native") != self.address.is_none() {
            return Err(ReadError::InvalidOutput);
        }
        let tier = if self.standard == "native" {
            "native"
        } else if self.group_class.as_deref() == Some("stable") {
            "stable"
        } else {
            "trusted"
        };
        let price_usd = match (self.price.as_deref(), self.observed, self.state.as_deref()) {
            (Some(value), Some(at), Some(state @ ("exact" | "stale"))) => {
                if self.future == Some(true) || nonnegative_integer(at)? > fresh.now {
                    unavailable("price observation is in the future")?
                } else {
                    fresh.seen(decimal(value)?, at, state == "stale")?
                }
            }
            (None, _, _) | (_, None, _) => {
                unavailable(self.reason.as_deref().unwrap_or("no price yet"))?
            }
            _ => unavailable("sources disagree")?,
        };
        Ok(ListedToken {
            chain: rank,
            address: self
                .address
                .as_deref()
                .map(|a| token_address(a, rank == "solana"))
                .transpose()?,
            symbol: self.symbol,
            name: self.name,
            logo: self.logo.filter(|logo| lowercase_hex(logo, 64)),
            decimals: self.decimals,
            tier,
            price_usd,
        })
    }
}

async fn read(store: &Store, query: Query) -> Result<TokenList, ReadError> {
    let rows: Vec<String> = match store {
        Store::Sqlx(pool) => {
            let mut tx = read_transaction(pool).await?;
            sqlx::query(REFUSE_FILTERING).execute(&mut *tx).await?;
            let seeded: bool = sqlx::query_scalar(REQUIRE_NATIVE)
                .bind(query.chain)
                .fetch_one(&mut *tx)
                .await?;
            if !seeded {
                return Err(ReadError::Unavailable);
            }
            let rows = sqlx::query_scalar(READ)
                .bind(query.chain)
                .bind(&query.containing)
                .bind(&query.hex_prefix)
                .bind(query.limit)
                .bind(query.mint)
                .fetch_all(&mut *tx)
                .await?;
            tx.commit().await?;
            rows
        }
        #[cfg(feature = "public-runtime")]
        Store::Pinned(reader) => {
            let mut client = reader.client.lock().await;
            let tx = reader.transaction(&mut client).await?;
            tx.batch_execute(REFUSE_FILTERING).await?;
            let seeded: bool = tx
                .query_one(REQUIRE_NATIVE, &[&query.chain])
                .await?
                .try_get(0)?;
            if !seeded {
                return Err(ReadError::Unavailable);
            }
            let rows = tx
                .query(
                    READ,
                    &[
                        &query.chain,
                        &query.containing,
                        &query.hex_prefix,
                        &query.limit,
                        &query.mint,
                    ],
                )
                .await?
                .into_iter()
                .map(|row| row.try_get(0))
                .collect::<Result<_, _>>()?;
            tx.commit().await?;
            rows
        }
    };
    let fresh = Freshness::new(unix_seconds()?, MARKET_STALE_SECONDS)?;
    let tokens = rows
        .iter()
        .map(|raw| {
            serde_json::from_str::<Row>(raw)
                .map_err(|_| ReadError::InvalidOutput)?
                .project(query.slug, fresh)
        })
        .collect::<Result<_, _>>()?;
    Ok(TokenList {
        chain: query.slug,
        tokens,
        as_of: fresh.now,
    })
}

pub(super) async fn handle(
    extract::State(state): extract::State<State>,
    extract::RawQuery(raw): extract::RawQuery,
) -> Response {
    answer(
        async { read(&state.store, parse_query(raw)?).await },
        "Token registry unavailable",
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_uses_pinned_nfkc_and_literal_like_patterns() {
        let q = parse_query(Some(
            "chain=base&q=%EF%BC%A5%EF%BC%B4%EF%BC%A8%25_%5C".into(),
        ))
        .unwrap();
        assert_eq!(q.containing.as_deref(), Some(r"%ETH\%\_\\%"));
        assert_eq!(q.hex_prefix, None);
        let q = parse_query(Some("chain=base&q=0xAb".into())).unwrap();
        assert_eq!(q.hex_prefix.as_deref(), Some("ab%"));
        for q in [
            "q=ETH",
            "chain=base&chain=solana",
            "chain=bad",
            "chain=base&limit=101",
            "chain=base&q=%00",
        ] {
            assert!(matches!(
                parse_query(Some(q.into())),
                Err(ReadError::InvalidTokenQuery)
            ));
        }
    }
}
