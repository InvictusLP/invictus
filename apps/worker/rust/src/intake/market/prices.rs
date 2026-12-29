//! USD prices of one chain's tokens, from the pools the indexer stored and the stable anchors a maintainer registered.
//! It takes no lease: two workers write the same rows from the same state, and the newer observation wins.
use crate::intake::*;
use invictus_data::price::{Amount, Pool, Price, Rules, decimal, prices};
use invictus_protocols::{Int, Ratio, tick::sqrt_price_to_price};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

const OFF_PEG: &str = "a stable anchor behind the price is off its peg";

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

/// Every anchor's price in the other anchors, each taken at 1 USD. `None` where no pool joins it to another.
/// Two anchors that disagree are both off: nothing here says which one moved.
fn observe(
    pools: &[Pool],
    anchors: &[i64],
    rules: &Rules,
    now: i64,
) -> Result<BTreeMap<i64, Option<Ratio>>, Error> {
    let one = Ratio::scaled(1.into(), 1.into(), 0, 0).map_err(|_| Error::InvalidConfig)?;
    let between: Vec<Pool> = pools
        .iter()
        .filter(|p| p.tokens.iter().all(|t| anchors.contains(t)))
        .cloned()
        .collect();
    anchors
        .iter()
        .map(|&anchor| {
            let others: HashMap<i64, Ratio> = anchors
                .iter()
                .filter(|&&a| a != anchor)
                .map(|&a| (a, one.clone()))
                .collect();
            let seen = prices(&between, &others, rules, now).map_err(|_| Error::InvalidConfig)?;
            let usd = match seen.get(&anchor) {
                Some(Price::Exact { usd, .. } | Price::Stale { usd, .. }) => Some(usd.clone()),
                _ => None,
            };
            Ok((anchor, usd))
        })
        .collect()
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
                face, observed_at, ..
            } => (Some(face), "disputed", Some(OFF_PEG), *observed_at),
            Price::Unavailable(reason) => (None, "unavailable", Some(*reason), latest),
        };
        let routes = match price {
            Price::Disputed { observed, .. } => {
                Some(json!({"atObservedPeg": decimal(observed, 36)}))
            }
            _ => routes,
        };
        self.ids.push(id);
        self.prices.push(usd.map(|usd| decimal(usd, 36)));
        self.states.push(state);
        self.reasons.push(reason);
        self.routes.push(routes.map(|r| r.to_string()));
        self.at.push(at);
    }
}

fn work(rows: Vec<Row>, anchors: Vec<i64>, rules: Rules, now: i64) -> Result<Rows, Error> {
    let pools = rows
        .into_iter()
        .map(|row| pool(row).ok_or(Error::Storage))
        .collect::<Result<Vec<_>, _>>()?;
    let Some(latest) = pools.iter().map(|p| p.observed_at).max() else {
        return Ok(Rows::default());
    };
    let one = Ratio::scaled(1.into(), 1.into(), 0, 0).map_err(|_| Error::InvalidConfig)?;
    let seen = observe(&pools, &anchors, &rules, now)?;
    let given: HashMap<i64, Ratio> = seen
        .iter()
        .map(|(&id, usd)| (id, usd.clone().unwrap_or_else(|| one.clone())))
        .collect();
    let mut out = Rows::default();
    for (id, usd) in &seen {
        // Registering an anchor is the maintainer's statement that it is worth 1 USD. Whether a pool confirms it is kept.
        let price = match usd {
            Some(usd) if !invictus_data::price::near(usd, &one, rules.peg_bps) => Price::Disputed {
                face: one.clone(),
                observed: usd.clone(),
                observed_at: latest,
            },
            _ => Price::Exact {
                usd: one.clone(),
                observed_at: latest,
            },
        };
        out.push(
            *id,
            &price,
            latest,
            Some(json!({"anchor":true,"pegObserved":usd.is_some()})),
        );
    }
    for (id, price) in prices(&pools, &given, &rules, now).map_err(|_| Error::InvalidConfig)? {
        out.push(id, &price, latest, None);
    }
    Ok(out)
}

impl Intake {
    /// Prices one chain. Without a registered stable anchor nothing is written: no price is better than a made-up one.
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
        let mut anchors: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT coalesce(t.equivalent_id,t.token_id) FROM asset.anchors a
             JOIN asset.tokens t USING(token_id) WHERE t.chain_no=$1 AND a.tier='stable'",
        )
        .bind(chain)
        .fetch_all(&self.pool)
        .await?;
        if anchors.is_empty() {
            return Ok(Report {
                pools: 0,
                stored: 0,
            });
        }
        anchors.sort_unstable();
        let rows: Vec<Row> = sqlx::query_as(include_str!("pools.sql"))
            .bind(chain)
            .bind(most as i64 + 1)
            .fetch_all(&self.pool)
            .await?;
        let pools = rows.len();
        // A cut list would price tokens from an arbitrary part of their pools.
        if pools > most {
            return Err(Error::InvalidConfig);
        }
        let out = tokio::task::spawn_blocking(move || work(rows, anchors, rules, now_ms / 1000))
            .await
            .map_err(|_| Error::Storage)??;
        if out.ids.is_empty() {
            return Ok(Report { pools, stored: 0 });
        }
        let mut tx = self.pool.begin().await?;
        set_transaction_limits(&mut tx).await?;
        self.require_owner(&mut tx, true).await?;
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
        tx.commit().await?;
        Ok(Report { pools, stored })
    }
}
