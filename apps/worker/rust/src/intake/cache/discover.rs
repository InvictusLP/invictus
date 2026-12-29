//! The highest k figures per sort. Each offer is O(log k), retaining k candidates per sort.
use crate::intake::*;
use attention::Pass;
use serde::Serialize;
#[cfg(test)]
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashSet};

const SORTS: [&str; 8] = [
    "tvl",
    "volume",
    "fees",
    "apr",
    "price",
    "marketCap",
    "fdv",
    "age",
];

#[derive(PartialEq, Eq, PartialOrd, Ord, Debug)]
struct Magnitude(usize, String, String);

#[derive(PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Decimal {
    Negative(Reverse<Magnitude>),
    Positive(Magnitude),
}

fn decimal(value: &str) -> Result<Decimal, Error> {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|c| c.is_ascii_digit())
        || unsigned.ends_with('.')
    {
        return Err(Error::InvalidConfig);
    }
    let whole = whole.trim_start_matches('0');
    let magnitude = Magnitude(
        whole.len(),
        whole.into(),
        fraction.trim_end_matches('0').into(),
    );
    Ok(if unsigned == value {
        Decimal::Positive(magnitude)
    } else {
        Decimal::Negative(Reverse(magnitude))
    })
}
type Ranking = BTreeSet<(Decimal, Reverse<i64>)>;

fn offer(rank: &mut Ranking, k: usize, id: i64, amount: &str) -> Result<(), Error> {
    rank.insert((decimal(amount)?, Reverse(id)));
    if rank.len() > k {
        rank.pop_first();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    stamp: i64,
    pool_ids: Vec<String>,
}

fn publish(
    rank: Ranking,
    pass: &Pass<'_>,
    chain: &str,
    sort: &str,
    tick_ms: i64,
) -> Result<Vec<String>, Error> {
    let page = Page {
        stamp: pass.now_ms / 1000,
        pool_ids: rank
            .into_iter()
            .rev()
            .map(|(_, id)| id.0.to_string())
            .collect(),
    };
    let body = serde_json::to_string(&page).map_err(|_| Error::InvalidConfig)?;
    Ok(vec![
        "SET".into(),
        format!("{}:discover:{chain}:all:{sort}", pass.env),
        body,
        "PX".into(),
        (tick_ms * 4).to_string(),
    ])
}

impl Intake {
    /// Deduplicate hot/warm memberships by id before batched reads, as the TypeScript handler does.
    pub async fn discover(
        &self,
        job: &queue::Job,
        pass: &Pass<'_>,
        k: usize,
        tick_ms: i64,
        cache: &mut impl Cache,
    ) -> Result<usize, Error> {
        if !(1..=500).contains(&k) || !(1..=3600000).contains(&tick_ms) {
            return Err(Error::InvalidConfig);
        }
        let chain = job.chain("discover")?;
        let mut seen = HashSet::new();
        let mut heaps = SORTS.map(|_| Ranking::new());
        for level in ["hot", "warm"] {
            let mut offset = 0;
            loop {
                self.renew(job).await?;
                pass.validate()?;
                let mut page = pass.ids(cache.command(pass.page(&chain, level, offset)).await?)?;
                let size = page.len();
                page.retain(|id| seen.insert(*id));
                if !page.is_empty() {
                    let figures:Vec<(i64,Vec<Option<String>>)>=sqlx::query_as(
                       "SELECT c.pool_id,ARRAY[c.tvl_usd::text,w.volume_usd::text,w.fees_usd::text,w.fee_apr::text,c.price_usd::text,
                        CASE WHEN c.sources->>'exclusions' IS NOT NULL THEN c.market_cap_usd::text END,c.fdv_usd::text,
                        extract(epoch FROM c.pool_created_at)::bigint::text] FROM market.pool_cards c
                        JOIN network.chains ch ON ch.chain_no=c.chain_no
                        LEFT JOIN market.pool_windows w ON w.pool_id=c.pool_id AND w.timeframe='1d'
                        WHERE c.pool_id=ANY($1::bigint[]) AND ch.caip2=$2")
                        .bind(page).bind(&chain).fetch_all(&self.pool).await?;
                    for (id, row) in figures {
                        if row.len() != SORTS.len() {
                            return Err(Error::InvalidConfig);
                        }
                        for (rank, amount) in heaps.iter_mut().zip(row) {
                            if let Some(amount) = amount {
                                offer(rank, k, id, &amount)?;
                            }
                        }
                    }
                }
                if size < pass.batch {
                    break;
                }
                offset = offset.checked_add(pass.batch).ok_or(Error::InvalidConfig)?;
            }
        }
        self.complete(job, async |_| {
            for (rank, sort) in heaps.into_iter().zip(SORTS) {
                pass.validate()?;
                let status = cache
                    .command(publish(rank, pass, &chain, sort, tick_ms)?)
                    .await?;
                if status != "OK" {
                    return Err(Error::Storage);
                }
            }
            Ok(seen.len())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn typescript_ranked_pages_preserve_decimal_and_id_precision() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/discover.json")).unwrap();
        let pass = Pass {
            env: "local",
            now_ms: 1700000000123,
            batch: 5,
            stop: &DrainCancellation::new(),
        };
        for (i, sort) in SORTS.into_iter().enumerate() {
            let mut rank = Ranking::new();
            for row in fixture["rows"].as_array().unwrap() {
                offer(
                    &mut rank,
                    3 + i,
                    row["id"].as_str().unwrap().parse().unwrap(),
                    row["value"].as_str().unwrap(),
                )
                .unwrap();
            }
            let page = publish(rank, &pass, "eip155:8453", sort, 15000).unwrap();
            assert_eq!(serde_json::json!(page), fixture["pages"][i]);
        }
    }
    #[test]
    fn all_prefixes_match_naive_sort() {
        for k in 1..=20 {
            let mut rank = Ranking::new();
            let mut all = Vec::new();
            for id in 1..=100 {
                let n = (id * 31) % 41 - 20;
                all.push((n, Reverse(id)));
                all.sort_unstable();
                offer(&mut rank, k, id, &n.to_string()).unwrap();
                assert!(
                    rank.iter()
                        .rev()
                        .map(|r| r.1)
                        .eq(all.iter().rev().take(k).map(|r| r.1))
                );
            }
        }
    }
}
