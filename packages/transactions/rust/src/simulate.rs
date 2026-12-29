use super::*;
use indexmap::{IndexMap, IndexSet};
use std::collections::HashMap;
fn asset(v: &V) -> Result<&str> {
    named(&v["asset"])
}
fn named(v: &V) -> Result<&str> {
    let s = text(v)?;
    if s == "native" || address(s) {
        Ok(s)
    } else {
        Err(BAD)
    }
}
fn net(changes: &[V]) -> Result<IndexMap<&str, BigInt>> {
    let mut out = IndexMap::new();
    for c in changes {
        *out.entry(asset(c)?).or_default() += amount(&c["delta"])?;
    }
    Ok(out)
}
pub fn bounds(changes: &[V], slippage: i64) -> Result<V> {
    if !(0..=BILLION).contains(&slippage) {
        return Err("slippage is between 0 and 1,000,000,000 parts per billion");
    }
    let mut result = vec![];
    for (a, d) in net(changes)? {
        if d == 0.into() {
            continue;
        }
        let (cap, min): (BigInt, BigInt) = if d < 0.into() {
            (-d, 0.into())
        } else {
            (0.into(), (d * (BILLION - slippage) + BILLION - 1) / BILLION)
        };
        result.push(object! {asset:a,maxOut:cap.to_string(),minIn:min.to_string()})
    }
    Ok(result.into())
}
pub fn swap_bounds(steps: &[V]) -> Result<V> {
    bounds(&swap_changes(steps)?, 0)
}
pub(crate) fn swap_changes(steps: &[V]) -> Result<Vec<V>> {
    let mut changes = vec![];
    for s in steps {
        let (input, output) = match text(&s["mode"])? {
            "exact-in" => ("amount", "bound"),
            "exact-out" => ("bound", "amount"),
            _ => return Err(BAD),
        };
        changes.push(object!{asset:text(&s["tokenIn"])?.to_ascii_lowercase(),delta:(-natural(&s[input])?).to_string()});
        changes.push(object!{asset:text(&s["tokenOut"])?.to_ascii_lowercase(),delta:natural(&s[output])?.to_string()});
    }
    Ok(changes)
}
pub fn check_bounds(bounds: &[V], changes: &[V]) -> Result<V> {
    let net = net(changes)?;
    let mut caps = HashMap::new();
    for b in bounds {
        let cap = natural(&b["maxOut"])?;
        let current = caps.entry(asset(b)?).or_insert_with(|| cap.clone());
        if cap < *current {
            *current = cap
        }
    }
    for (&a, d) in &net {
        if d >= &0.into() {
            continue;
        }
        let out = -d;
        let Some(cap) = caps.get(a) else {
            return Ok(object! {reason:"unexpected-outflow",asset:a,out:out.to_string()});
        };
        if &out > cap {
            return Ok(
                object! {reason:"outflow-over-bound",asset:a,out:out.to_string(),maxOut:cap.to_string()},
            );
        }
    }
    for b in bounds {
        let a = asset(b)?;
        let min = natural(&b["minIn"])?;
        let got = net.get(a).cloned().unwrap_or_default().max(0.into());
        if got < min {
            return Ok(
                object! {reason:"inflow-under-bound",asset:a,"in":got.to_string(),minIn:min.to_string()},
            );
        }
    }
    Ok(V::Null)
}
fn validate_grants(grants: &[V]) -> Result<()> {
    for g in grants {
        let target = match text(&g["kind"])? {
            "nft" => "operator",
            "erc20" => {
                natural(&g["amount"])?;
                "spender"
            }
            _ => return Err(BAD),
        };
        if !address(text(&g["token"])?) || !address(text(&g[target])?) {
            return Err(BAD);
        }
    }
    Ok(())
}
pub fn check_grants(allowed: &[V], grants: &[V]) -> Result<V> {
    validate_grants(grants)?;
    let mut free: Vec<_> = allowed.iter().collect();
    for g in grants {
        if let Some(i) = free.iter().position(|a| {
            g["kind"] == "erc20" && ["token", "spender", "amount"].iter().all(|&k| a[k] == g[k])
        }) {
            free.swap_remove(i);
        } else {
            return Ok(object! {reason:"unconfirmed-allowance",grant:g.clone()});
        }
    }
    Ok(V::Null)
}
pub(crate) fn verify(request: &V, simulate: impl FnOnce(V) -> Result<V>) -> Result<V> {
    let result = simulate(
        object! {chain:request["chain"].clone(),from:request["from"].clone(),calls:request["calls"].clone(),bounds:request["bounds"].clone(),assets:request["assets"].clone()},
    )?;
    natural(&result["block"])?;
    natural(&result["gasUsed"])?;
    let changes = list(&result["changes"])?;
    let grants = list(&result["grants"])?;
    validate_grants(grants)?;
    let refusal = check_bounds(list(&request["bounds"])?, changes)?;
    if result["reverted"].as_bool().ok_or(BAD)? {
        return Ok(object! {ok:false,reason:"reverted"});
    }
    if result["balanceMismatch"].as_bool().ok_or(BAD)? {
        return Ok(object! {ok:false,reason:"balance-mismatch",result:result});
    }
    if !refusal.is_null() {
        return Ok(object! {ok:false,reason:"out-of-bounds",refusal:refusal,result:result});
    }
    let refusal = check_grants(list(&request["allowances"])?, grants)?;
    if !refusal.is_null() {
        return Ok(object! {ok:false,reason:"unconfirmed-allowance",refusal:refusal,result:result});
    }
    Ok(object! {ok:true,result:result})
}

const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daafcb7c0b9fed2e0b5ec0eec6ee8bb53b6";
const APPROVE: &str = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const ALL: &str = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
fn digits(v: &V) -> Result<&str> {
    let s = text(v)?.strip_prefix("0x").ok_or(BAD)?;
    if !s
        .bytes()
        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(BAD);
    }
    Ok(s)
}
fn quantity(v: &V) -> Result<BigInt> {
    let s = digits(v)?;
    if s.len() > 63 || s.len() > 1 && s.starts_with('0') {
        return Err(BAD);
    }
    BigInt::parse_bytes(s.as_bytes(), 16).ok_or(BAD)
}
fn log(
    entry: &V,
    wallet: &str,
    changes: &mut Vec<V>,
    grants: &mut Vec<V>,
    nft_outflows: &mut Vec<V>,
) -> Result<()> {
    let token = text(&entry["address"])?.to_ascii_lowercase();
    let topics = list(&entry["topics"])?;
    let data = digits(&entry["data"])?;
    if !address(&token)
        || !text(&entry["address"])?.starts_with("0x")
        || topics.len() > 4
        || data.len() % 2 != 0
    {
        return Err(BAD);
    }
    for t in topics {
        if digits(t)?.len() != 64 {
            return Err(BAD);
        }
    }
    let [event, from, to, ..] = topics else {
        return Ok(());
    };
    let value = || {
        if data.len() == 64 {
            BigInt::parse_bytes(data.as_bytes(), 16).ok_or(BAD)
        } else {
            Err(BAD)
        }
    };
    let owner = text(from)?[26..] == wallet[2..];
    let target = format!("0x{}", &text(to)?[26..]);
    match (text(event)?, topics.len()) {
        (TRANSFER, 3) => {
            let n = value()?;
            // A zero or self transfer still names a token whose balance must be measured.
            if owner || target == wallet {
                let n = match (owner, target == wallet) {
                    (true, false) => -n,
                    (false, true) => n,
                    _ => 0.into(),
                };
                let asset = match token.as_str() {
                    "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
                    | "0xfffffffffffffffffffffffffffffffffffffffe" => "native",
                    _ => &token,
                };
                changes.push(object! {asset:asset,delta:n.to_string()});
            }
        }
        (TRANSFER, 4) => {
            if !data.is_empty()
                || [from, to].iter().any(|topic| {
                    !topic
                        .as_str()
                        .is_some_and(|s| s.starts_with("0x000000000000000000000000"))
                })
            {
                return Err(BAD);
            }
            if owner && target != wallet {
                let id = BigInt::parse_bytes(digits(&topics[3])?.as_bytes(), 16).ok_or(BAD)?;
                nft_outflows.push(object! {token:token,tokenId:id.to_string(),to:target});
            }
        }
        (APPROVE, 3) if owner => {
            let n = value()?;
            if n != 0.into() {
                grants.push(object! {kind:"erc20",token:token,spender:target,amount:n.to_string()})
            }
        }
        (APPROVE, 4) if owner && target != "0x0000000000000000000000000000000000000000" => {
            grants.push(object! {kind:"nft",token:token,operator:target})
        }
        (ALL, 3) if owner && value()? != 0.into() => {
            grants.push(object! {kind:"nft",token:token,operator:target})
        }
        _ => {}
    }
    Ok(())
}
/// Multicall3, the same address on every chain; it reads the native balance inside the simulation.
const MULTICALL: &str = "0xcA11bde05977b3631167028862bE2a173976CA11";
/// Calls in one simulated block, the balance reads included.
const MAX_CALLS: usize = 256;
fn balance(answer: &V) -> Result<BigInt> {
    let word = digits(&answer["returnData"])?;
    if answer["status"] != "0x1" || !list(&answer["logs"])?.is_empty() || word.len() != 64 {
        return Err(BAD);
    }
    BigInt::parse_bytes(word.as_bytes(), 16).ok_or(BAD)
}
/// Balance changes are measured, not taken from logs: the wallet's balances are read before and after
/// its calls in the same simulated block, for the native asset, every asset the request names (`bounds`,
/// `assets`) and every token that logs a transfer of the wallet's. A token first seen in a log needs a
/// second and last run that reads it too. `balanceMismatch` tells that the logs and the balances
/// disagree. A token that neither the request nor a log names is not seen. The caller supplies the
/// guarded transport.
pub fn eth_simulate(request: &V, mut rpc: impl FnMut(V) -> Result<V>) -> Result<V> {
    let from = text(&request["from"])?;
    let wallet = from.to_ascii_lowercase();
    if !address(&wallet) {
        return Err(BAD);
    }
    let calls = list(&request["calls"])?;
    let mut assets = IndexSet::from(["native".to_owned()]);
    if !request["bounds"].is_null() {
        for b in list(&request["bounds"])? {
            assets.insert(asset(b)?.to_owned());
        }
    }
    if !request["assets"].is_null() {
        for a in list(&request["assets"])? {
            assets.insert(named(a)?.to_owned());
        }
    }
    let mut user = vec![];
    for c in calls {
        user.push(object!{from:from,to:text(&c["to"])?,data:text(&c["data"])?,value:format!("0x{:x}",natural(&c["value"])?)});
    }
    for _ in 0..2 {
        if calls.len() + 2 * assets.len() > MAX_CALLS {
            return Err(BAD);
        }
        let reads: Vec<_> = assets
            .iter()
            .map(|a| {
                let (to, selector) = if a == "native" {
                    (MULTICALL, "4d2301cc") // getEthBalance(address)
                } else {
                    (a.as_str(), "70a08231") // balanceOf(address)
                };
                object! {from:from,to:to,data:format!("0x{selector}{:0>64}",&wallet[2..]),value:"0x0"}
            })
            .collect();
        let sent = [&reads[..], &user, &reads].concat();
        let raw = rpc(
            object! {chain:text(&request["chain"])?,method:"eth_simulateV1",params:[{blockStateCalls:[{calls:sent.clone()}],traceTransfers:true,validation:false},"latest"]},
        )?;
        let [block] = list(&raw)? else {
            return Err(BAD);
        };
        let number = quantity(&block["number"])?;
        let answers = list(&block["calls"])?;
        if answers.len() != calls.len() + 2 * reads.len() {
            return Err(BAD);
        }
        let (before, rest) = answers.split_at(reads.len());
        let (answers, after) = rest.split_at(calls.len());
        let mut gas = BigInt::default();
        let mut reverted = false;
        let mut grants = vec![];
        let mut deltas = vec![];
        let mut nft_outflows = vec![];
        for answer in answers {
            gas += quantity(&answer["gasUsed"])?;
            match text(&answer["status"])? {
                "0x0" => reverted = true,
                "0x1" => {
                    let logs = list(&answer["logs"])?;
                    if logs.len() > 10000 {
                        return Err(BAD);
                    }
                    for entry in logs {
                        log(entry, &wallet, &mut deltas, &mut grants, &mut nft_outflows)?
                    }
                }
                _ => return Err(BAD),
            }
        }
        let mut logged = net(&deltas)?;
        let known = assets.len();
        assets.extend(logged.keys().map(|a| a.to_string()));
        if assets.len() > known {
            continue;
        }
        let mut measured = HashMap::new();
        for (a, (x, y)) in assets.iter().zip(before.iter().zip(after)) {
            measured.insert(a.as_str(), balance(y)? - balance(x)?);
            logged.entry(a).or_default();
        }
        let mismatch = logged.iter().any(|(a, d)| measured[a] != *d);
        let changes: Vec<_> = logged
            .keys()
            .filter(|&a| measured[a] != 0.into())
            .map(|&a| object! {asset:a,delta:measured[a].to_string()})
            .collect();
        return Ok(
            object! {block:number.to_string(),gasUsed:gas.to_string(),reverted:reverted,grants:grants,changes:changes,nftOutflows:nft_outflows,balanceMismatch:mismatch},
        );
    }
    Err("unmeasured-asset")
}
