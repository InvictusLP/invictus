//! Revision-guarded cache refill with a compare-and-set cursor per page.
use crate::intake::*;
use serde::Serialize;
use serde_json::Value;

const TTL: &str = "300000";
const MARKER: &str = include_str!("../marker.lua");
const NEWER: &str = include_str!("../newer.lua");

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Fields {
    #[serde(skip_serializing_if = "Option::is_none")]
    sqrt_price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tick: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_bin_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    liquidity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fee_ppb: Option<String>,
}
#[derive(Serialize)]
struct Delta<'a> {
    writer: &'static str,
    rev: String,
    fields: &'a Fields,
}

fn publish(env: &str, id: i64, rev: i64, f: &Fields) -> Result<Option<Vec<String>>, Error> {
    if rev < 0 || id <= 0 {
        return Err(Error::InvalidConfig);
    }
    let payload = serde_json::to_string(&Delta {
        writer: "event",
        rev: rev.to_string(),
        fields: f,
    })
    .map_err(|_| Error::InvalidConfig)?;
    let mut args = vec![
        "EVAL".into(),
        NEWER.into(),
        "1".into(),
        format!("{env}:pool:{id}"),
        format!("{env}:t:pool/{id}"),
        payload,
        "rev".into(),
        format!("{rev:019}"),
    ];
    for (key, value) in [
        ("sqrtPrice", &f.sqrt_price),
        ("tick", &f.tick),
        ("activeBinId", &f.active_bin_id),
        ("liquidity", &f.liquidity),
        ("feePpb", &f.fee_ppb),
    ] {
        if let Some(value) = value {
            args.push(key.into());
            args.push(value.clone());
        }
    }
    Ok((args.len() > 8).then_some(args))
}

fn cursor(text: &str) -> Option<i64> {
    let (owner, id) = text.strip_prefix("refilling:")?.split_once(':')?;
    if owner.is_empty()
        || owner.len() > 64
        || !owner
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f' | b'-'))
        || !id.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    id.parse().ok()
}

async fn swap(cache: &mut impl Cache, key: &str, held: &str, next: &str) -> Result<bool, Error> {
    let result = cache
        .command(vec![
            "EVAL".into(),
            MARKER.into(),
            "1".into(),
            key.into(),
            held.into(),
            next.into(),
            if next == "ready" { "0" } else { TTL }.into(),
        ])
        .await?;
    match result.as_i64() {
        Some(0) => Ok(false),
        Some(1) => Ok(true),
        _ => Err(Error::Storage),
    }
}

pub struct Settings {
    pub batch: i32,
    pub concurrency: usize,
    pub max_pools: i32,
}

type State = (
    i64,
    i64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

impl Intake {
    pub async fn warm_up(
        &self,
        job: &queue::Job,
        env: &str,
        s: Settings,
        stop: &DrainCancellation,
        cache: &mut impl Cache,
    ) -> Result<bool, Error> {
        job.check_tick("warm-up", 0, s.batch)?;
        if !matches!(env, "local" | "staging" | "production")
            || !(1..=64).contains(&s.concurrency)
            || !(1..=1000000).contains(&s.max_pools)
        {
            return Err(Error::InvalidConfig);
        }
        let key = format!("{env}:warm:marker");
        let marker = |id: i64| format!("refilling:{}:{id}", job.owner());
        let seen = cache.command(vec!["GET".into(), key.clone()]).await?;
        let mut after = match seen {
            Value::Null => {
                if cache
                    .command(vec![
                        "SET".into(),
                        key.clone(),
                        marker(0),
                        "PX".into(),
                        TTL.into(),
                        "NX".into(),
                    ])
                    .await?
                    != "OK"
                {
                    return self.complete(job, async |_| Ok(false)).await;
                }
                0
            }
            Value::String(text) => {
                let Some(id) = cursor(&text) else {
                    return self.complete(job, async |_| Ok(false)).await;
                };
                if !swap(cache, &key, &text, &marker(id)).await? {
                    return self.complete(job, async |_| Ok(false)).await;
                }
                id
            }
            _ => return Err(Error::Storage),
        };
        let mut remaining = s.max_pools;
        while remaining > 0 {
            if stop.stop_requested() {
                return Err(Error::NotReady);
            }
            let limit = s.batch.min(remaining);
            self.renew(job).await?;
            let page:Vec<State>=sqlx::query_as("SELECT pool_id,revision,sqrt_price::text,tick::text,active_bin_id::text,
              liquidity::text,fee_ppb::text FROM market.pool_state WHERE pool_id>$1 ORDER BY pool_id LIMIT $2::integer")
                .bind(after).bind(limit).fetch_all(&self.pool).await?;
            for chunk in page.chunks(s.concurrency) {
                let mut calls = Vec::new();
                for (id, rev, price, tick, bin, liq, fee) in chunk {
                    if let Some(args) = publish(
                        env,
                        *id,
                        *rev,
                        &Fields {
                            sqrt_price: price.clone(),
                            tick: tick.clone(),
                            active_bin_id: bin.clone(),
                            liquidity: liq.clone(),
                            fee_ppb: fee.clone(),
                        },
                    )? {
                        calls.push(args);
                    }
                }
                let count = calls.len();
                if count == 0 {
                    continue;
                }
                let replies = cache.pipeline(calls).await?;
                if replies.len() != count
                    || !replies.iter().all(|r| matches!(r.as_i64(), Some(0 | 1)))
                {
                    return Err(Error::Storage);
                }
            }
            if page.len() < limit as usize {
                return self
                    .complete(job, async |_| {
                        swap(cache, &key, &marker(after), "ready").await
                    })
                    .await;
            }
            let last = page.last().ok_or(Error::Storage)?.0;
            if !swap(cache, &key, &marker(after), &marker(last)).await? {
                break;
            }
            after = last;
            remaining -= limit;
        }
        self.complete(job, async |_| Ok(false)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_delta_and_script_match_typescript() {
        let f = Fields {
            sqrt_price: Some("79228162514264337593543950336".into()),
            tick: Some("0".into()),
            active_bin_id: None,
            liquidity: Some("1".into()),
            fee_ppb: Some("500000".into()),
        };
        let expected: Vec<String> =
            serde_json::from_str(include_str!("../../../tests/fixtures/warm.json")).unwrap();
        assert_eq!(
            publish("local", 123, 9007199254740993, &f)
                .unwrap()
                .unwrap(),
            expected
        );
        assert_eq!(cursor("refilling:ab-cd:1024"), Some(1024));
        for bad in [
            "ready",
            "refilling::1",
            "refilling:a:-3",
            "refilling:a:99999999999999999999999",
        ] {
            assert_eq!(cursor(bad), None);
        }
    }
}
