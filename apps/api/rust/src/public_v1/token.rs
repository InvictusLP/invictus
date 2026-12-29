//! `GET /v1/tokens/{chain}/{address}`: one token, its registry tier, price and what the security checkers stored.
use std::collections::{BTreeMap, HashMap};

use axum::{
    extract::{Path, State, rejection::PathRejection},
    http::HeaderMap,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    MARKET_STALE_SECONDS, ReadError, address,
    card::figure,
    http::{Policy, Problem, cached},
    input::Input,
    measurement::{Freshness, decimal, unavailable},
    path::given,
    store::{Param, Statement, parse},
    tokens, unix_seconds,
};

const POLICY: Policy = Policy {
    operation: "getToken",
    max_age: 30,
    stale: 300,
};
pub(super) const SECURITY_STALE_SECONDS: u64 = 1_209_600; // The default of `api.market.securityStaleAfterSeconds`.
const READ: &str = "
SELECT encode(t.address, 'hex') AS address, t.symbol, t.name, t.logo_url AS logo, t.decimals, t.standard,
       t.trust_tier, g.class AS group_class, p.price_usd::text AS price, p.state, p.reason,
       extract(epoch FROM p.observed_at)::bigint AS at,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object('source', r.source, 'buy_tax_bps', r.buy_tax_bps,
                 'sell_tax_bps', r.sell_tax_bps, 'findings', r.findings,
                 'at', extract(epoch FROM r.checked_at)::bigint) ORDER BY r.source)
         FROM asset.risks r WHERE r.token_id = t.token_id), '[]'::jsonb) AS risks
FROM asset.tokens t
JOIN network.chains ch ON ch.chain_no = t.chain_no AND ch.enabled
LEFT JOIN asset.groups g ON g.group_id = t.group_id
LEFT JOIN asset.prices p ON p.token_id = t.token_id
WHERE ch.caip2 = $1::text AND t.address = $2::bytea";

const SOURCES: [&str; 5] = [
    "goplus",
    "rugcheck",
    "honeypot",
    "geckoterminal",
    "simulation",
];
const CHECKS: [&str; 12] = [
    "honeypot",
    "open-source",
    "proxy",
    "mintable",
    "owner-can-change-balance",
    "hidden-owner",
    "blacklist",
    "transfer-pausable",
    "freezable",
    "metadata-mutable",
    "transfer-fee",
    "transfer-hook",
];

#[derive(Deserialize)]
struct Row {
    #[serde(flatten)]
    token: tokens::Row,
    risks: Vec<Risk>,
}

/// One checker's row of `asset.risks`.
#[derive(Deserialize)]
pub(super) struct Risk {
    source: String,
    buy_tax_bps: Option<u32>,
    sell_tax_bps: Option<u32>,
    findings: Value,
    at: i64,
}

/// What `market.pool_risks` says of a pool's locked liquidity, checked at `at`.
pub(super) struct Locked {
    source: &'static str,
    percent: String,
    at: i64,
}

impl Locked {
    /// `None` for a source that is not known.
    pub(super) fn new(source: &str, percent: &str, at: i64) -> Result<Option<Self>, ReadError> {
        let percent = decimal(percent)?;
        let known = SOURCES.into_iter().find(|known| *known == source);
        Ok(known.map(|source| Self {
            source,
            percent,
            at,
        }))
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Severity {
    None,
    Caution,
    Danger,
}

impl Severity {
    const fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Caution => "caution",
            Self::Danger => "danger",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    check: String,
    risk: Severity,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Findings {
    checks: Vec<Check>,
    holders: Option<u64>,
    top_holders_percent: Option<String>,
    unavailable: Option<String>,
}

impl Findings {
    /// The findings a checker stored, or `None` when the row does not hold any.
    fn of(value: &Value) -> Option<Self> {
        let within = |text: &Option<String>, max| {
            text.as_ref()
                .is_none_or(|text| text.encode_utf16().count() <= max)
        };
        // An optional finding is absent, never null.
        if value.as_object()?.values().any(Value::is_null) {
            return None;
        }
        Self::deserialize(value).ok().filter(|findings| {
            findings.checks.len() <= 16
                && findings
                    .checks
                    .iter()
                    .all(|check| check.check.encode_utf16().count() <= 40)
                && within(&findings.top_holders_percent, 80)
                && within(&findings.unavailable, 200)
        })
    }
}

/// Basis points as percent text with two places.
fn percent(bps: u32) -> String {
    format!("{}.{:02}", bps / 100, bps % 100)
}

/// What the checkers' rows say together. A check no row answered is left out, never passed; two rows that answer one
/// check keep the worse risk. A tax and a holder figure come from the first row that read it. A row whose source or
/// findings are not known, or that says it has no answer, is ignored. The rows arrive ordered by source, so which
/// reading wins a tie never depends on the plan. The figure is as old as the oldest reading it rests on.
pub(super) fn security(
    risks: &[Risk],
    locked: Option<&Locked>,
    fresh: Freshness,
) -> Result<Value, ReadError> {
    let answered: Vec<(&'static str, &Risk, Findings)> = risks
        .iter()
        .filter_map(|risk| {
            let source = SOURCES.into_iter().find(|source| *source == risk.source)?;
            let findings = Findings::of(&risk.findings)?;
            findings
                .unavailable
                .is_none()
                .then_some((source, risk, findings))
        })
        .collect();
    let read_at = answered.iter().map(|(_, risk, _)| risk.at);
    let Some(oldest) = read_at.chain(locked.map(|locked| locked.at)).min() else {
        let said = risks
            .iter()
            .find_map(|risk| Findings::of(&risk.findings)?.unavailable);
        let reason = said
            .as_deref()
            .unwrap_or("no security checker has answered yet");
        return Ok(json!(unavailable::<Value>(reason)?));
    };
    let mut worst: BTreeMap<&str, (Severity, &str)> = BTreeMap::new();
    for (source, _, findings) in &answered {
        for Check { check, risk } in &findings.checks {
            let Some(check) = CHECKS.into_iter().find(|known| known == check) else {
                continue;
            };
            let seen = worst.entry(check).or_insert((*risk, source));
            if *risk > seen.0 {
                *seen = (*risk, source);
            }
        }
    }
    let tax = |pick: fn(&Risk) -> Option<u32>| -> Result<Value, ReadError> {
        let hit = answered
            .iter()
            .find_map(|(source, risk, _)| Some((source, percent(pick(risk)?), risk.at)));
        Ok(match hit {
            Some((source, value, at)) => {
                json!({"source": source, "value": fresh.seen(value, at, false)?})
            }
            None => json!({"source": null, "value": unavailable::<String>("unread")?}),
        })
    };
    let holders = answered.iter().find_map(|(source, _, findings)| {
        Some(json!({"source": source, "value": findings.holders?}))
    });
    let top = answered.iter().find_map(|(source, _, findings)| {
        let value = decimal(findings.top_holders_percent.as_deref()?).ok()?;
        Some(json!({"source": source, "value": value}))
    });
    let checks: Vec<Value> = worst
        .into_iter()
        .map(|(check, (risk, source))| json!({"check": check, "risk": risk.name(), "source": source}))
        .collect();
    let value = json!({
        "checks": checks,
        "buyTaxPercent": tax(|risk| risk.buy_tax_bps)?,
        "sellTaxPercent": tax(|risk| risk.sell_tax_bps)?,
        "holders": holders,
        "topHoldersPercent": top,
        "lockedLiquidityPercent": locked.map(|locked| json!({"source": locked.source, "value": locked.percent})),
    });
    Ok(json!(figure(Some(value), Some(oldest), "", fresh)?))
}

/// One token as the stored tables hold it. What third parties declare about a token has no stored source and time yet,
/// so it is null.
async fn page(
    state: &super::State,
    chain: (&'static str, &'static str),
    text: &str,
) -> Result<Value, ReadError> {
    let (slug, caip2) = chain;
    let missing = || Problem::not_found("No such token");
    let reference = if slug == "solana" {
        address::account(text)
    } else {
        address::evm(text, &[20])
    }
    .ok_or_else(missing)?;
    let params = vec![caip2.into(), Param::Bytes(Some(reference))];
    let [rows] = state.store.read([Statement::new(READ, params)]).await?;
    let rows: Vec<Row> = parse(&rows)?;
    let row = rows.first().ok_or_else(missing)?;
    let token = row.token.token(slug)?.ok_or_else(missing)?;
    let now = unix_seconds()?;
    let fresh = Freshness::new(now, MARKET_STALE_SECONDS)?;
    let checked = Freshness::new(now, SECURITY_STALE_SECONDS)?;
    Ok(json!({
        "token": token,
        "tier": row.token.tier(),
        "security": security(&row.risks, None, checked)?,
        "priceUsd": row.token.price(fresh)?,
        "description": null,
        "links": null,
        "socials": null,
        "tags": null,
        "creators": null,
        "launchpad": null,
        "asOf": fresh.now,
    }))
}

pub(super) async fn handle(
    State(state): State<super::State>,
    path: Result<Path<HashMap<String, String>>, PathRejection>,
    headers: HeaderMap,
) -> Response {
    let parsed = given(path).and_then(|path| {
        let mut input = Input::path(path);
        let chain = input.chain();
        let address = input.text("address", 1, 64, None);
        let parsed = input.finish()?;
        chain
            .zip(address)
            .map(|(chain, address)| (chain, address, parsed))
            .ok_or_else(|| Problem::invalid(Vec::new()))
    });
    let (chain, address, input) = match parsed {
        Ok(parsed) => parsed,
        Err(problem) => return problem.into_response(),
    };
    let input = json!({ "path": input });
    let read = page(&state, chain, &address);
    cached(&state.cache, &headers, POLICY, &input, read).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risk(source: &str, findings: Value, at: i64) -> Risk {
        Risk {
            source: source.to_owned(),
            buy_tax_bps: None,
            sell_tax_bps: Some(5),
            findings,
            at,
        }
    }

    #[test]
    fn the_worse_answer_wins_and_an_unanswered_check_is_left_out() {
        let fresh = Freshness::new(100, 50).unwrap();
        let answer = security(
            &[
                risk("goplus", json!({"checks": [{"check": "mintable", "risk": "caution"}, {"check": "made-up", "risk": "none"}], "topHoldersPercent": "5%"}), 90),
                risk("honeypot", json!({"checks": [{"check": "mintable", "risk": "danger"}], "holders": 3}), 40),
                risk("mystery", json!({"checks": [{"check": "proxy", "risk": "danger"}]}), 1),
                risk("rugcheck", json!({"checks": "none"}), 1),
            ],
            None,            fresh,
        )
        .unwrap();
        assert_eq!(answer["status"], "stale");
        assert_eq!(answer["observedAt"], 40);
        assert_eq!(
            answer["value"]["checks"],
            json!([{"check": "mintable", "risk": "danger", "source": "honeypot"}])
        );
        assert_eq!(answer["value"]["topHoldersPercent"], Value::Null);
        assert_eq!(answer["value"]["holders"]["value"], 3);
        assert_eq!(answer["value"]["buyTaxPercent"]["source"], Value::Null);
        assert_eq!(answer["value"]["sellTaxPercent"]["value"]["value"], "0.05");
    }

    #[test]
    fn no_answer_is_never_a_pass() {
        let fresh = Freshness::new(100, 50).unwrap();
        for (risks, reason) in [
            (vec![], "no security checker has answered yet"),
            (
                vec![risk(
                    "goplus",
                    json!({"checks": [], "unavailable": "no answer"}),
                    90,
                )],
                "no answer",
            ),
        ] {
            assert_eq!(
                security(&risks, None, fresh),
                Ok(json!({"status": "unavailable", "reason": reason}))
            );
        }
    }
}
