//! One bounded due page. Every group has two calls. A damaged group cannot poison a sibling.
use crate::intake::*;
use alloy_primitives::U256;
use invictus_protocols::{Int, tick};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::intake) struct Settings {
    tick_ms: i32,
    batch: usize,
    lookahead_ms: i64,
    retry: Retry,
    max_attempts: i32,
    done_batch: usize,
    pub(in crate::intake) multicall: Limits,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Retry {
    base_ms: i32,
    cap_ms: i32,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Limits {
    pub gas_per_member: i32,
    pub max_return_bytes: usize,
    pub max_members: usize,
}
impl Settings {
    pub(in crate::intake) fn parse(row: &Value) -> Option<Self> {
        let s: Self = serde_json::from_value(row.clone()).ok()?;
        ((1..=3600000).contains(&s.tick_ms)
            && (1..=5000).contains(&s.batch)
            && (0..=3600000).contains(&s.lookahead_ms)
            && (1..=s.retry.cap_ms).contains(&s.retry.base_ms)
            && s.retry.cap_ms <= 3600000
            && (1..=100).contains(&s.max_attempts)
            && (1..=1000).contains(&s.done_batch)
            && (1..=30000000).contains(&s.multicall.gas_per_member)
            && (32..=1048576).contains(&s.multicall.max_return_bytes)
            && (1..=1000).contains(&s.multicall.max_members))
        .then_some(s)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub target: String,
    pub call_data: String,
}
pub struct Page {
    pub block: i64,
    pub answers: Vec<Option<Vec<u8>>>,
}
pub(in crate::intake) struct Target {
    pub(in crate::intake) deployment: i32,
    pool: String,
    token0: String,
    token1: String,
}

pub(in crate::intake) async fn targets(
    queue: &Intake,
    chain: &str,
    ids: &[i64],
) -> Result<HashMap<String, Target>, Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows:Vec<(String,i32,String,String,String)>=sqlx::query_as(
        "SELECT p.pool_id::text,p.deployment_id,encode(p.pool_ref,'hex'),encode(a.address,'hex'),encode(b.address,'hex')
         FROM market.pools p JOIN network.chains c USING(chain_no)
         JOIN dex.variants v USING(variant_id) JOIN dex.protocols pr USING(protocol_id)
         JOIN asset.tokens a ON a.token_id=p.token0_id JOIN asset.tokens b ON b.token_id=p.token1_id
         WHERE p.pool_id=ANY($1::bigint[]) AND c.caip2=$2 AND pr.slug='uniswap' AND v.slug='v3'
         AND octet_length(p.pool_ref)=20 AND octet_length(a.address)=20 AND octet_length(b.address)=20")
        .bind(ids).bind(chain).fetch_all(&queue.pool).await?;
    Ok(rows
        .into_iter()
        .map(|(id, deployment, pool, token0, token1)| {
            (
                id,
                Target {
                    deployment,
                    pool,
                    token0,
                    token1,
                },
            )
        })
        .collect())
}

impl Target {
    pub(in crate::intake) fn calls(&self, group: &str) -> Option<[Member; 2]> {
        let call = |address: &str, data: &str| Member {
            target: format!("0x{address}"),
            call_data: format!("0x{data}"),
        };
        Some(match group {
            "active-liquidity" => [call(&self.pool, "3850c7bd"), call(&self.pool, "1a686502")],
            "fee-growth" => [call(&self.pool, "f3058399"), call(&self.pool, "46141319")],
            "balances" => {
                let data = format!("70a08231{:0>64}", self.pool);
                [call(&self.token0, &data), call(&self.token1, &data)]
            }
            _ => return None,
        })
    }
}

pub(in crate::intake) type Fields = Vec<(&'static str, String)>;
pub(in crate::intake) fn decode(group: &str, answers: &[Option<Vec<u8>>]) -> Option<Fields> {
    let a = answers.first()?.as_deref()?;
    let b = answers.get(1)?.as_deref()?;
    let uint = |word: &[u8]| (word.len() == 32).then(|| U256::from_be_slice(word).to_string());
    let second = uint(b)?;
    match group {
        "balances" => Some(vec![("reserve0", uint(a)?), ("reserve1", second)]),
        "fee-growth" => Some(vec![
            ("fee_growth_global0", uint(a)?),
            ("fee_growth_global1", second),
        ]),
        "active-liquidity" => {
            if a.len() != 224 || b[..16].iter().any(|x| *x != 0) {
                return None;
            }
            let price = uint(&a[..32])?.parse::<Int>().ok()?;
            let index = i32::from_be_bytes(a[60..64].try_into().ok()?);
            if a[32..61]
                .iter()
                .any(|&v| v != if index < 0 { 255 } else { 0 })
            {
                return None;
            }
            let exact = tick::sqrt_price_to_tick(&price).ok()?;
            if index != exact
                && !(index == exact - 1 && price == tick::tick_to_sqrt_price(exact).ok()?)
            {
                return None;
            }
            Some(vec![
                ("sqrt_price", price.to_string()),
                ("tick", index.to_string()),
                ("liquidity", second),
            ])
        }
        _ => None,
    }
}

pub(in crate::intake) fn publish(env: &str, id: &str, block: i64, fields: Fields) -> Vec<String> {
    // Keys are static and values are integer strings. Preserve insertion order in the wire JSON.
    let pairs = fields
        .iter()
        .map(|(key, v)| format!(r#""{key}":"{v}""#))
        .collect::<Vec<_>>()
        .join(",");
    let payload = format!(r#"{{"writer":"read","readRev":"{block}","fields":{{{pairs}}}}}"#);
    let mut cmd = vec![
        "EVAL".into(),
        include_str!("../newer.lua").into(),
        "1".into(),
        format!("{env}:pool:{id}"),
        format!("{env}:t:pool/{id}"),
        payload,
        "readRev".into(),
        format!("{block:019}"),
    ];
    for (name, value) in fields {
        cmd.extend([name.into(), value]);
    }
    cmd
}

pub(in crate::intake) async fn pipeline(
    cache: &mut impl Cache,
    calls: Vec<Vec<String>>,
) -> Result<(), Error> {
    let count = calls.len();
    if count == 0 {
        return Ok(());
    }
    let replies = cache.pipeline(calls).await?;
    if replies.len() != count || !replies.iter().all(|v| matches!(v.as_i64(), Some(0 | 1))) {
        return Err(Error::Storage);
    }
    Ok(())
}

struct Due {
    member: String,
    deadline: String,
}
impl Due {
    fn parts(&self) -> (&str, &str) {
        let mut parts = self.member.split('|');
        (
            parts.next().unwrap_or_default(),
            parts.next().unwrap_or_default(),
        )
    }
}

pub(in crate::intake) async fn run(
    queue: &Intake,
    job: &queue::Job,
    pass: &attention::Pass<'_>,
    s: Settings,
    cache: &mut impl Cache,
    read: impl AsyncFnOnce(Vec<Member>, Limits) -> Result<Option<Page>, Error>,
) -> Result<(), Error> {
    let chain = job.chain("refresh")?;
    let env = pass.env;
    let due = format!("{env}:due:{chain}");
    let fails = format!("{env}:due:fail:{chain}");
    let by = pass
        .now_ms
        .checked_add(s.lookahead_ms)
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or(Error::InvalidConfig)?;
    let taken = cache
        .command(vec![
            "EVAL".into(),
            include_str!("take.lua").into(),
            "1".into(),
            due.clone(),
            by.to_string(),
            s.batch.to_string(),
        ])
        .await?;
    let flat = taken
        .as_array()
        .filter(|a| a.len() <= s.batch * 2 && a.len() % 2 == 0)
        .ok_or(Error::Storage)?;
    let mut members = Vec::new();
    let mut ids = Vec::new();
    for pair in flat.chunks_exact(2) {
        let row = Due {
            member: pair[0]
                .as_str()
                .filter(|m| m.len() <= 512)
                .ok_or(Error::Storage)?
                .into(),
            deadline: pair[1]
                .as_str()
                .and_then(|t| t.parse::<i64>().ok())
                .filter(|t| t.unsigned_abs() <= 9_007_199_254_740_991)
                .ok_or(Error::Storage)?
                .to_string(),
        };
        if let Ok(id) = row.parts().0.parse::<i64>() {
            ids.push(id)
        }
        members.push(row);
    }
    let targets = targets(queue, &chain, &ids).await?;
    let mut calls = Vec::new();
    let mut planned = Vec::new();
    for row in &members {
        let (id, group) = row.parts();
        let offset = targets
            .get(id)
            .and_then(|target| target.calls(group))
            .map(|pair| {
                let index = calls.len();
                calls.extend(pair);
                index
            });
        planned.push((row, id, group, offset));
    }
    let page = if calls.is_empty() {
        None
    } else {
        let count = calls.len();
        Some(
            read(calls, s.multicall)
                .await?
                .filter(|p| {
                    (0..=9_007_199_254_740_991).contains(&p.block)
                        && p.answers.len() == count
                        && p.answers
                            .iter()
                            .flatten()
                            .all(|r| r.len() <= s.multicall.max_return_bytes)
                })
                .ok_or(Error::NotReady)?,
        )
    };
    let mut by_pool: HashMap<&str, Fields> = HashMap::new();
    let mut order = Vec::new();
    let mut done = Vec::new();
    let mut failed = Vec::new();
    for (row, id, group, offset) in planned {
        let decoded = offset.and_then(|i| decode(group, page.as_ref()?.answers.get(i..i + 2)?));
        if let Some(fields) = decoded {
            by_pool
                .entry(id)
                .or_insert_with(|| {
                    order.push(id);
                    Vec::new()
                })
                .extend(fields);
            done.push(row);
        } else {
            failed.push(row)
        }
    }
    if pass.stop.stop_requested() {
        return Err(Error::NotReady);
    }
    queue.renew(job).await?;
    if let Some(page) = page {
        let calls = order
            .into_iter()
            .filter_map(|id| Some(publish(env, id, page.block, by_pool.remove(id)?)))
            .collect();
        pipeline(cache, calls).await?;
    }
    for batch in done.chunks(s.done_batch) {
        let mut cmd = vec![
            "EVAL".into(),
            include_str!("done.lua").into(),
            "1".into(),
            due.clone(),
        ];
        for row in batch {
            cmd.extend([row.member.clone(), row.deadline.clone()]);
        }
        cache.command(cmd).await?.as_i64().ok_or(Error::Storage)?;
    }
    if !done.is_empty() {
        let mut clear = vec!["HDEL".into(), fails.clone()];
        clear.extend(done.into_iter().map(|m| m.member.clone()));
        cache.command(clear).await?.as_i64().ok_or(Error::Storage)?;
    }
    for batch in failed.chunks(s.done_batch) {
        queue.renew(job).await?;
        let calls = batch
            .iter()
            .map(|row| {
                vec![
                    "EVAL".into(),
                    include_str!("fail.lua").into(),
                    "2".into(),
                    due.clone(),
                    fails.clone(),
                    row.member.clone(),
                    row.deadline.clone(),
                    pass.now_ms.to_string(),
                    s.retry.base_ms.to_string(),
                    s.retry.cap_ms.to_string(),
                    s.max_attempts.to_string(),
                ]
            })
            .collect();
        let replies = cache.pipeline(calls).await?;
        if replies.len() != batch.len()
            || !replies
                .iter()
                .all(|v| matches!(v[0].as_i64(), Some(0..=2)) && v[1].as_i64().is_some())
        {
            return Err(Error::Storage);
        }
    }
    queue.complete(job, async |_| Ok(())).await
}
