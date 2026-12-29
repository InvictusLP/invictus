//! `GET /v1/tokens`: the trusted token registry of one chain.
use axum::{
    extract::{RawQuery, State},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use unicode_normalization::UnicodeNormalization;

use super::{
    MARKET_STALE_SECONDS, ReadError, address,
    card::{StoredToken, TokenRef},
    http::{Policy, Problem, cached},
    input::Input,
    measurement::{Freshness, Measured, decimal, unavailable},
    store::{Param, Statement, parse},
    unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "listTokens",
    max_age: 30,
    stale: 300,
};
const REGISTRY: &str = "
SELECT encode(t.address, 'hex') AS address, t.symbol, t.name, t.logo_url AS logo, t.decimals, t.standard,
       t.trust_tier, g.class AS group_class, p.price_usd::text AS price, p.state, p.reason,
       extract(epoch FROM p.observed_at)::bigint AS at
FROM asset.tokens t
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN asset.groups g ON g.group_id = t.group_id
LEFT JOIN asset.prices p ON p.token_id = t.token_id
WHERE ch.caip2 = $1::text AND (t.standard = 'native' OR t.trust_tier = 'trusted')
  AND t.symbol IS NOT NULL AND t.name IS NOT NULL AND t.decimals IS NOT NULL
  AND ($2::text IS NULL OR t.symbol ILIKE $2 OR t.name ILIKE $2 OR encode(t.address, 'hex') LIKE $3::text
       OR t.address = $5::bytea)
ORDER BY (t.standard = 'native') DESC, coalesce(g.class = 'stable', false) DESC, t.symbol, t.token_id
LIMIT $4::bigint";

/// The text compared in search: trimmed, in Unicode compatibility composition (NFKC). The stored text stays raw.
pub(super) fn search_text(text: &str) -> String {
    // What JavaScript's `trim` takes off: Unicode's white space and the byte order mark, but not U+0085.
    text.trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'))
        .nfkc()
        .collect()
}

/// A `LIKE` pattern's own `%`, `_` and `\` taken literally.
pub(super) fn literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A stored token with its registry standing and price, as `asset.tokens`, `asset.groups` and `asset.prices` hold it.
#[derive(Deserialize)]
pub(super) struct Row {
    address: Option<String>,
    symbol: Option<String>,
    name: Option<String>,
    logo: Option<String>,
    decimals: Option<u8>,
    standard: String,
    trust_tier: String,
    group_class: Option<String>,
    price: Option<String>,
    state: Option<String>,
    reason: Option<String>,
    at: Option<i64>,
}

impl Row {
    pub(super) fn token(&self, chain: &'static str) -> Result<Option<TokenRef>, ReadError> {
        StoredToken {
            address: self.address.as_deref(),
            symbol: self.symbol.as_deref(),
            name: self.name.as_deref(),
            logo: self.logo.as_deref(),
            decimals: self.decimals,
        }
        .wire(chain)
    }

    /// Why the token is on the registry; `None` when it is not.
    pub(super) fn tier(&self) -> Option<&'static str> {
        if self.standard == "native" {
            Some("native")
        } else if self.trust_tier != "trusted" {
            None
        } else if self.group_class.as_deref() == Some("stable") {
            Some("stable")
        } else {
            Some("trusted")
        }
    }

    /// `exact` while fresh, `stale` as stored or past the bound, else `unavailable` with its reason.
    pub(super) fn price(&self, fresh: Freshness) -> Result<Measured<String>, ReadError> {
        match (self.price.as_deref(), self.at, self.state.as_deref()) {
            (Some(price), Some(at), Some(state @ ("exact" | "stale"))) => {
                fresh.seen(decimal(price)?, at, state == "stale")
            }
            (Some(_), Some(_), _) => unavailable("sources disagree"),
            _ => unavailable(self.reason.as_deref().unwrap_or("no price yet")),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listed {
    #[serde(flatten)]
    token: TokenRef,
    tier: &'static str,
    price_usd: Measured<String>,
}

struct Query {
    slug: &'static str,
    chain: &'static str,
    text: String,
    limit: i64,
}

fn parse_query(raw: Option<&str>) -> Result<(Query, Value), Problem> {
    let mut input = Input::query(raw)?;
    let chain = input.chain();
    let text = input.text("q", 0, 80, Some("")).unwrap_or_default();
    let limit = input.integer("limit", 1, 100, 50);
    let parsed = input.finish()?;
    let (slug, chain) = chain.ok_or_else(|| Problem::invalid(Vec::new()))?;
    Ok((
        Query {
            slug,
            chain,
            text: search_text(&text),
            limit,
        },
        parsed,
    ))
}

impl Query {
    fn statement(&self) -> Statement {
        let lowered = self.text.to_lowercase();
        let hex = lowered.strip_prefix("0x").unwrap_or(&lowered);
        let is_hex = !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit());
        let mint = (self.slug == "solana")
            .then(|| address::account(&self.text))
            .flatten();
        Statement::new(
            REGISTRY,
            vec![
                self.chain.into(),
                Param::Text((!self.text.is_empty()).then(|| format!("%{}%", literal(&self.text)))),
                Param::Text(is_hex.then(|| format!("{hex}%"))),
                Param::Integer(self.limit),
                Param::Bytes(mint),
            ],
        )
    }
}

async fn list(state: &super::State, query: Query) -> Result<Value, ReadError> {
    let [rows] = state.store.read([query.statement()]).await?;
    let fresh = Freshness::new(unix_seconds()?, MARKET_STALE_SECONDS)?;
    let mut tokens = Vec::with_capacity(rows.len());
    for row in parse::<Row>(&rows)? {
        if let (Some(token), Some(tier)) = (row.token(query.slug)?, row.tier()) {
            tokens.push(Listed {
                token,
                tier,
                price_usd: row.price(fresh)?,
            });
        }
    }
    Ok(json!({"chain": query.slug, "tokens": tokens, "asOf": fresh.now}))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
) -> Response {
    let (query, input) = match parse_query(raw.as_deref()) {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let input = json!({ "query": input });
    cached(&state.cache, &headers, POLICY, &input, list(&state, query)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(param: &Param) -> Option<&str> {
        match param {
            Param::Text(value) => value.as_deref(),
            _ => None,
        }
    }

    #[test]
    fn search_text_is_composed_and_matched_literally() {
        let (query, _) =
            parse_query(Some("chain=base&q=%EF%BC%A5%EF%BC%B4%EF%BC%A8%25_%5C")).unwrap();
        let statement = query.statement();
        assert_eq!(text(&statement.params[1]), Some(r"%ETH\%\_\\%"));
        assert_eq!(text(&statement.params[2]), None);
        let (query, _) = parse_query(Some("chain=base&q=0xAb")).unwrap();
        assert_eq!(text(&query.statement().params[2]), Some("ab%"));
    }

    #[test]
    fn a_registry_query_outside_the_contract_is_refused() {
        for raw in [
            "q=ETH",
            "chain=base&chain=solana",
            "chain=bad",
            "chain=base&limit=101",
            "chain=base&surprise=1",
        ] {
            assert!(parse_query(Some(raw)).is_err(), "{raw}");
        }
    }
}
