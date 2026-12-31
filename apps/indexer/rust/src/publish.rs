//! Redis command construction. The port runs bounded pipelines and checks
//! every reply. Use the exact Lua scripts shared with the TypeScript writer.
use crate::batch::{Draft, Event, Swap};
use alloy_primitives::hex;
use serde_json::json;
use std::{collections::BTreeMap, num::NonZeroUsize};
type Result<T> = std::result::Result<T, &'static str>;
const SET: &str = include_str!("../../../../packages/data/src/live/scripts/set-if-newer.ts");
const ADD: &str = include_str!("../../../../packages/data/src/live/scripts/swaps-add.ts");
const ROLLBACK: &str = include_str!("../../../../packages/data/src/live/scripts/swaps-rollback.ts");
pub(crate) const LIMIT: usize = 50;
const INTERVALS: [&str; 11] = [
    "1s", "5s", "15s", "30s", "1m", "5m", "15m", "30m", "1h", "4h", "1d",
];
pub type Command = Vec<String>;
pub type Debts = BTreeMap<i64, Option<u64>>;
pub trait Port {
    /// Recheck attention before a long sleep ends. Zero means poll now.
    fn wait_ms(&mut self, base: u64, _empty: bool, _now: u64, elapsed: u64) -> u64 {
        base.saturating_sub(elapsed)
    }
    fn enabled(&self) -> bool {
        true
    }
    fn pipeline(&mut self, calls: &[Command]) -> Result<Vec<Option<String>>>;
}
pub struct Settings<'a> {
    pub env: &'a str,
    pub length: usize,
    pub ttl: NonZeroUsize,
    pub concurrency: NonZeroUsize,
}
pub struct Pool<'a> {
    pub id: i64,
    pub revision: u128,
    pub draft: &'a Draft,
    pub swaps: Vec<LiveSwap>,
    pub candles: Vec<Bar>,
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSwap {
    pub id: String,
    pub time: u64,
    pub amount0: String,
    pub amount1: String,
    pub tx_hash: String,
    pub sender: Option<String>,
}
impl From<&Event<Swap>> for LiveSwap {
    fn from(s: &Event<Swap>) -> Self {
        Self {
            id: format!("{}-{}", s.at.height, s.at.index),
            time: s.at.time_ms / 1000,
            amount0: s.data.amounts[0].to_string(),
            amount1: s.data.amounts[1].to_string(),
            tx_hash: hex::encode_prefixed(s.at.tx),
            sender: Some(hex::encode_prefixed(s.data.sender)),
        }
    }
}
pub struct Bar {
    pub interval: String,
    pub time: u64,
    pub quote: [String; 4],
    pub volume: [String; 2],
    pub trades: u64,
}
fn script(source: &str, key: String, args: Vec<String>) -> Result<Command> {
    let body = source
        .split_once("= `")
        .and_then(|(_, s)| s.split_once("`;"))
        .map(|(s, _)| s)
        .ok_or("missing shared Lua script")?;
    if body.contains("${") {
        return Err("unexpected Lua interpolation");
    }
    let mut words = vec!["EVAL".into(), body.into(), "1".into(), key];
    words.extend(args);
    Ok(words)
}
fn padded(rev: u128) -> Result<String> {
    let text = format!("{rev:019}");
    if text.len() != 19 {
        return Err("revision exceeds 19 digits");
    }
    Ok(text)
}
impl Settings<'_> {
    fn validate(&self) -> Result<()> {
        if self.length < LIMIT || !matches!(self.env, "local" | "staging" | "production") {
            return Err("invalid publish settings");
        }
        Ok(())
    }
    fn run(&self, port: &mut impl Port, calls: &[Command]) -> Result<Vec<Option<String>>> {
        let mut replies = vec![];
        for group in calls.chunks(self.concurrency.get()) {
            let answers = port.pipeline(group)?;
            if answers.len() != group.len() {
                return Err("incomplete pipeline");
            }
            replies.extend(answers);
        }
        Ok(replies)
    }
    fn channel(&self, id: i64) -> String {
        format!("{}:t:pool/{id}", self.env)
    }
    pub fn publish(&self, port: &mut impl Port, pools: &[Pool<'_>], republish: bool) -> Result<()> {
        self.validate()?;
        let env = self.env;
        let mut calls = vec![];
        for pool in pools {
            let id = pool.id;
            let channel = self.channel(id);
            let rev = padded(pool.revision)?;
            let d = pool.draft;
            let mut fields = BTreeMap::new();
            for (k, v) in [
                ("tick", d.tick.map(|x| x.to_string())),
                ("sqrtPrice", d.sqrt_price.as_ref().map(ToString::to_string)),
                ("liquidity", d.liquidity.as_ref().map(ToString::to_string)),
                ("activeBinId", d.active_bin.map(|x| x.to_string())),
                ("feePpb", d.fee_ppb.map(|x| x.to_string())),
                ("reserve0", d.reserves.as_ref().map(|r| r[0].to_string())),
                ("reserve1", d.reserves.as_ref().map(|r| r[1].to_string())),
            ] {
                if let Some(v) = v {
                    fields.insert(k, v);
                }
            }
            if !fields.is_empty() {
                let message =
                    json!({"writer":"event","rev":pool.revision.to_string(),"fields":fields});
                let mut args = vec![
                    channel.clone(),
                    message.to_string(),
                    "rev".into(),
                    rev.clone(),
                ];
                for (k, v) in fields {
                    args.push(k.into());
                    args.push(v)
                }
                calls.push(script(SET, format!("{env}:pool:{id}"), args)?);
            }
            if !pool.swaps.is_empty() {
                let mut args = vec![
                    channel.clone(),
                    self.length.to_string(),
                    self.ttl.to_string(),
                    u8::from(republish).to_string(),
                ];
                for s in &pool.swaps[pool.swaps.len().saturating_sub(LIMIT)..] {
                    args.push(s.id.clone());
                    args.push(serde_json::to_string(s).map_err(|_| "invalid live swap")?);
                }
                calls.push(script(ADD, format!("{env}:swaps:{id}"), args)?);
            }
            let mut newest = BTreeMap::new();
            for bar in &pool.candles {
                let name = bar.interval.as_str();
                if !INTERVALS.contains(&name) {
                    return Err("invalid candle interval");
                }
                if newest
                    .get(name)
                    .is_none_or(|held: &&Bar| bar.time > held.time)
                {
                    newest.insert(name, bar);
                }
            }
            for (name, c) in newest {
                let row = json!({"interval":name,"time":c.time,"quote":{"open":c.quote[0],"high":c.quote[1],"low":c.quote[2],"close":c.quote[3]},
                    "volume_token0":c.volume[0],"volume_token1":c.volume[1],"token0_usd":null,"token1_usd":null,"usd_coverage":"none","basis":"swap","trades":c.trades});
                let message =
                    json!({"writer":"candle","rev":pool.revision.to_string(),"candle":row});
                calls.push(script(
                    SET,
                    format!("{env}:candle:{id}:{name}"),
                    vec![
                        channel.clone(),
                        message.to_string(),
                        "rev".into(),
                        rev.clone(),
                        "json".into(),
                        row.to_string(),
                    ],
                )?);
            }
        }
        self.run(port, &calls)?;
        Ok(())
    }
    /// The snapshot contains recent pools plus all owed pools that still exist.
    /// Clear by (pool, observed block) only after cleanup, replay and resets succeed.
    pub fn reconcile(
        &self,
        port: &mut impl Port,
        pools: &[Pool<'_>],
        tip: u64,
        owed: &Debts,
    ) -> Result<()> {
        self.validate()?;
        let env = self.env;
        let asks: Vec<_> = pools
            .iter()
            .map(|p| vec!["HGET".into(), format!("{env}:pool:{}", p.id), "rev".into()])
            .collect();
        let held = self.run(port, &asks)?;
        let mut cleanup = vec![];
        let mut missing = owed.clone();
        let candles = |id: i64| INTERVALS.map(|s| format!("{env}:candle:{id}:{s}"));
        for (p, revision) in pools.iter().zip(held) {
            let id = p.id;
            let expected = padded(p.revision)?;
            let debt = missing.remove(&id);
            let mut del = vec!["DEL".into()];
            if debt.is_some() || revision.is_some_and(|r| r > expected) {
                del.push(format!("{env}:pool:{id}"))
            }
            if debt == Some(None) {
                del.push(format!("{env}:swaps:{id}"))
            }
            del.extend(candles(id));
            cleanup.push(del);
            if let Some(block) = debt.unwrap_or(Some(tip)) {
                let first = block.checked_add(1).ok_or("rollback height overflow")?;
                cleanup.push(script(
                    ROLLBACK,
                    format!("{env}:swaps:{id}"),
                    vec![self.channel(id), format!("{first}-0"), self.ttl.to_string()],
                )?);
            }
        }
        for id in missing.into_keys() {
            let mut del = vec![
                "DEL".into(),
                format!("{env}:pool:{id}"),
                format!("{env}:swaps:{id}"),
            ];
            del.extend(candles(id));
            cleanup.push(del)
        }
        self.run(port, &cleanup)?;
        self.publish(port, pools, true)?;
        let reset: Vec<_> = owed
            .keys()
            .map(|&id| {
                vec![
                    "PUBLISH".into(),
                    self.channel(id),
                    r#"{"writer":"reset"}"#.into(),
                ]
            })
            .collect();
        self.run(port, &reset)?;
        Ok(())
    }
}
#[test]
fn reset_before_clear() {
    struct Fake(bool, Vec<String>);
    impl Port for Fake {
        fn pipeline(&mut self, calls: &[Command]) -> Result<Vec<Option<String>>> {
            for call in calls {
                self.1.push(call[0].clone());
                if self.0 && call[0] == "PUBLISH" {
                    return Err("offline");
                }
            }
            Ok(vec![None; calls.len()])
        }
    }
    let mut f = Fake(true, vec![]);
    let settings = Settings {
        env: "local",
        length: 50,
        ttl: 60.try_into().unwrap(),
        concurrency: 1.try_into().unwrap(),
    };
    let debts = Debts::from([(7, None)]);
    assert!(settings.reconcile(&mut f, &[], 8, &debts).is_err());
    f.0 = false;
    settings.reconcile(&mut f, &[], 8, &debts).unwrap();
    assert_eq!(f.1, ["DEL", "PUBLISH", "DEL", "PUBLISH"]);
    for source in [SET, ADD, ROLLBACK] {
        assert!(script(source, "k".into(), vec![]).is_ok());
    }
}
