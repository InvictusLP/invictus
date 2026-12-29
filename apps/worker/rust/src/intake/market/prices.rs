//! USD prices from independent observations and verified, sufficiently liquid pool routes.
//! A page lock fences acknowledgements. A newer observation wins across pages.
use crate::intake::*;
use invictus_data::price::{
    Amount, Anchor, NO_ROUTE, OFF_PEG, Pool, Price, Rules, decimal, near, prices,
};
use invictus_protocols::{Int, Ratio, tick::sqrt_price_to_price};
use serde_json::{Value, json};
use std::collections::HashMap;

type Row = (i64, i64, i64, i16, i16, String, String, Option<String>, i64);

pub struct Report {
    pub pools: usize,
    pub stored: u64,
}

fn pool(row: Row) -> Option<Pool> {
    let (id, a, b, da, db, ra, rb, sqrt, observed_at) = row;
    let (da, db) = (u8::try_from(da).ok()?, u8::try_from(db).ok()?);
    let held: [Int; 2] = [ra.parse().ok()?, rb.parse().ok()?];
    let price = match sqrt {
        Some(p) => sqrt_price_to_price(p.parse().ok()?, da, db),
        None => Ratio::scaled(held[1].clone(), held[0].clone(), da, db),
    }
    .ok()?;
    let [x, y] = held;
    Some(Pool {
        id,
        tokens: [a, b],
        price,
        reserves: [
            Amount {
                units: x,
                decimals: da,
            },
            Amount {
                units: y,
                decimals: db,
            },
        ],
        observed_at,
    })
}

#[derive(Default)]
struct Rows {
    ids: Vec<i64>,
    prices: Vec<Option<String>>,
    states: Vec<&'static str>,
    reasons: Vec<Option<&'static str>>,
    routes: Vec<Option<String>>,
    at: Vec<i64>,
}

impl Rows {
    fn push(&mut self, id: i64, price: &Price, latest: i64, routes: Option<Value>) {
        let (usd, state, reason, at) = match price {
            Price::Exact { usd, observed_at } => (Some(usd), "exact", None, *observed_at),
            Price::Stale { usd, observed_at } => (Some(usd), "stale", None, *observed_at),
            Price::Disputed {
                usd,
                reason,
                observed_at,
            } => (Some(usd), "disputed", Some(*reason), *observed_at),
            Price::Unavailable(reason) => (None, "unavailable", Some(*reason), latest),
        };
        self.ids.push(id);
        self.prices.push(usd.map(|usd| decimal(usd, 36)));
        self.states.push(state);
        self.reasons.push(reason);
        self.routes.push(routes.map(|mut r| {
            if usd.is_some() {
                r["asOf"] = json!(at);
            }
            r.to_string()
        }));
        self.at.push(latest);
    }
}

type Observation = (i64, bool, Option<String>, Option<i64>, Option<i64>);

fn work(
    rows: Vec<Row>,
    observations: Vec<Observation>,
    targets: Vec<i64>,
    rules: Rules,
    now: i64,
) -> Result<Rows, Error> {
    let pools = rows
        .into_iter()
        .map(|row| pool(row).ok_or(Error::Storage))
        .collect::<Result<Vec<_>, _>>()?;
    let mut given = HashMap::new();
    let mut out = Rows::default();
    let one = Ratio::scaled(1.into(), 1.into(), 0, 0).map_err(|_| Error::Storage)?;
    for (id, stable, raw, at, until) in observations {
        let price = if let (Some(raw), Some(at), Some(until)) = (raw, at, until) {
            let units = raw.parse().map_err(|_| Error::Storage)?;
            let usd = Ratio::scaled(units, 1.into(), 0, 36).map_err(|_| Error::Storage)?;
            if now >= until {
                if now - until < rules.max_age_s {
                    Price::Stale {
                        usd,
                        observed_at: at,
                    }
                } else {
                    Price::Unavailable("expired USD observation")
                }
            } else {
                given.insert(
                    id,
                    Anchor {
                        usd: usd.clone(),
                        stable,
                    },
                );
                if stable && !near(&usd, &one, rules.peg_bps) {
                    Price::Disputed {
                        usd,
                        reason: OFF_PEG,
                        observed_at: at,
                    }
                } else {
                    Price::Exact {
                        usd,
                        observed_at: at,
                    }
                }
            }
        } else {
            Price::Unavailable("no independent USD observation")
        };
        out.push(id, &price, now, Some(json!({"source":"chainlink"})));
    }
    let derived = prices(&pools, &given, &rules, now).map_err(|_| Error::Storage)?;
    for id in targets {
        if !out.ids.contains(&id) {
            out.push(
                id,
                derived.get(&id).unwrap_or(&Price::Unavailable(NO_ROUTE)),
                now,
                Some(json!({"source":"routes"})),
            );
        }
    }
    Ok(out)
}

impl Intake {
    /// Claim a page of changed pools. Loading two adjacent layers includes every eligible
    /// two-hop route for its target tokens, without scanning unrelated pools.
    pub async fn price_tokens(
        &self,
        chain: i16,
        now_ms: i64,
        cfg: &Value,
    ) -> Result<Report, Error> {
        let number = |key: &str| {
            cfg[key]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or(Error::InvalidConfig)
        };
        let rules = Rules {
            min_weight_usd: number("min_weight_usd")?.into(),
            outlier_bps: number("outlier_bps")?,
            peg_bps: number("peg_bps")?,
            max_routes: number("max_routes")? as usize,
            max_age_s: number("max_age_s")?.into(),
        };
        let most = number("max_pools")? as usize;
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
        let now = now_ms / 1000;
        let batch = service::number(cfg, "batch")?;
        // The input cursor and its page commit together. Each side uses (token_id,pool_id).
        let advanced: bool = sqlx::query_scalar(include_str!("quotes.sql"))
            .bind(chain)
            .bind(batch)
            .fetch_one(&mut *tx)
            .await?;
        if advanced {
            self.track_claim("token-prices", None)?;
        }
        let due:Vec<i64>=sqlx::query_scalar("SELECT pool_id FROM market.pool_due WHERE chain_no=$1 AND price_at<=greatest(now(),to_timestamp($2::bigint))
           ORDER BY price_at,pool_id LIMIT $3 FOR UPDATE SKIP LOCKED").bind(chain).bind(now).bind(service::number(cfg,"batch")?).fetch_all(&mut *tx).await?;
        if due.is_empty() {
            tx.commit().await?;
            return Ok(Report {
                pools: 0,
                stored: 0,
            });
        }
        let observations:Vec<Observation>=sqlx::query_as("SELECT DISTINCT ON (coalesce(t.equivalent_id,t.token_id)) coalesce(t.equivalent_id,t.token_id),a.tier='stable',
            trunc(o.price_usd*1e36)::text,extract(epoch FROM o.observed_at)::bigint,extract(epoch FROM o.valid_until)::bigint
            FROM asset.anchors a JOIN asset.tokens t USING(token_id) JOIN asset.groups g USING(group_id)
            LEFT JOIN LATERAL (SELECT * FROM asset.usd_observations WHERE token_id=t.token_id AND source='chainlink'
                AND observed_at<=to_timestamp($2::bigint) ORDER BY observed_at DESC LIMIT 1) o ON true
            WHERE t.chain_no=$1 AND t.issuance='canonical' AND g.slug IN ('usdc','usdt','usdg','eth','btc','sol','bnb','hype')
            ORDER BY coalesce(t.equivalent_id,t.token_id),o.observed_at DESC NULLS LAST,t.token_id LIMIT 257").bind(chain).bind(now).fetch_all(&mut *tx).await?;
        if observations.len() > 256 {
            return Err(Error::InvalidConfig);
        }
        let anchor_ids: Vec<_> = observations.iter().map(|r| r.0).collect();
        let targets:Vec<i64>=sqlx::query_scalar("SELECT DISTINCT coalesce(t.equivalent_id,t.token_id) FROM market.pool_due p
          JOIN asset.tokens t ON t.token_id IN (p.token0_id,p.token1_id)
          WHERE p.pool_id=ANY($1) AND NOT (coalesce(t.equivalent_id,t.token_id)=ANY($2)) ORDER BY 1")
          .bind(&due).bind(&anchor_ids).fetch_all(&mut *tx).await?;
        let rows: Vec<Row> = sqlx::query_as(include_str!("pools.sql"))
            .bind(chain)
            .bind(most as i64 + 1)
            .bind(&targets)
            .bind(&anchor_ids)
            .fetch_all(&mut *tx)
            .await?;
        let pools = rows.len();
        let max_age = rules.max_age_s;
        // Reconsider a feed at its actual heartbeat even when it is shorter than
        // the route lifetime. Only a live observation or a route has an expiry.
        let expires = observations
            .iter()
            .filter_map(|v| v.4)
            .flat_map(|at| [at, at.saturating_add(max_age)])
            .chain(
                rows.iter()
                    .map(|row| row.8.saturating_add(max_age).saturating_add(1)),
            )
            .filter(|at| *at > now)
            .min();
        let out = tokio::task::spawn_blocking(move || {
            work(
                if pools > most { vec![] } else { rows },
                observations,
                targets,
                rules,
                now,
            )
        })
        .await
        .map_err(|_| Error::Storage)??;
        sqlx::query(
            "UPDATE market.pool_due SET price_at=to_timestamp($2::bigint),card_at=now() WHERE pool_id=ANY($1)",
        )
        .bind(&due)
        .bind(expires)
        .execute(&mut *tx)
        .await?;
        let stored = sqlx::query(include_str!("store.sql"))
            .bind(chain)
            .bind(&out.ids)
            .bind(&out.prices)
            .bind(&out.states)
            .bind(&out.reasons)
            .bind(&out.routes)
            .bind(&out.at)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        if stored > 0 {
            sqlx::query("INSERT INTO asset.supply_due AS q(token_id,chain_no,next_at)
                SELECT t.token_id,t.chain_no,CASE WHEN p.state='exact' THEN now() END
                FROM asset.tokens t JOIN asset.prices p USING(token_id)
                WHERE t.chain_no=$1 AND t.address IS NOT NULL AND t.equivalent_id IS NULL AND t.token_id=ANY($2)
                ON CONFLICT(token_id) DO UPDATE SET next_at=excluded.next_at,revision=q.revision+1
                WHERE (q.next_at IS NULL)<>(excluded.next_at IS NULL)")
                .bind(chain).bind(&out.ids).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO asset.usd_observations(token_id,observed_at,valid_until,price_usd,source)
               SELECT p.token_id,p.observed_at,p.observed_at+$2::bigint*interval '1 second',p.price_usd,'routes'
               FROM asset.prices p WHERE p.token_id=ANY($1) AND p.state='exact' AND p.routes->>'source'='routes'
               AND EXISTS(SELECT 1 FROM market.pairs x WHERE x.quote_token_id=p.token_id) ON CONFLICT DO NOTHING")
               .bind(&out.ids).bind(max_age).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        if due.len() >= number("batch")? as usize {
            self.track_claim("token-prices", None)?;
        }
        Ok(Report { pools, stored })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_never_substitutes_for_a_recent_quote() {
        let rules = Rules {
            min_weight_usd: 1000,
            outlier_bps: 1000,
            peg_bps: 100,
            max_routes: 64,
            max_age_s: 300,
        };
        let rows = work(
            vec![],
            vec![
                (1, true, None, None, None),
                (
                    2,
                    true,
                    Some(format!("999{}", "0".repeat(33))),
                    Some(900),
                    Some(1100),
                ),
                (
                    3,
                    true,
                    Some(format!("9{}", "0".repeat(35))),
                    Some(900),
                    Some(1100),
                ),
                (
                    4,
                    false,
                    Some(format!("12{}", "0".repeat(36))),
                    Some(500),
                    Some(1000),
                ),
                (
                    5,
                    false,
                    Some(format!("99{}", "0".repeat(36))),
                    Some(400),
                    Some(700),
                ),
            ],
            vec![],
            rules,
            1000,
        )
        .unwrap();
        assert_eq!(
            rows.states,
            ["unavailable", "exact", "disputed", "stale", "unavailable"]
        );
        assert_eq!(
            rows.prices,
            [
                None,
                Some("0.999".into()),
                Some("0.9".into()),
                Some("12".into()),
                None
            ]
        );
        for i in [0, 2, 4] {
            assert!(rows.reasons[i].is_some());
        }
    }
}
