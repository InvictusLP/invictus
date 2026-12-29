use super::*;
use alloy_primitives::{Address, U256};
use std::collections::HashMap;

#[derive(Clone, Copy)]
pub enum Contract {
    Token,
    Router,
    Wrapped,
    Manager(Mint),
}
#[derive(Clone, Copy)]
pub enum Mint {
    Fee,
    Spacing,
    Slipstream,
}
#[derive(Default)]
pub struct Registry(HashMap<(String, Address), Contract>);
impl Registry {
    pub fn register(&mut self, chain: &str, address: &str, contract: Contract) -> Result<()> {
        let key = (chain.to_owned(), address.parse().map_err(|_| BAD)?);
        if self.0.contains_key(&key) {
            return Err("contract registered twice");
        }
        self.0.insert(key, contract);
        Ok(())
    }
}
#[derive(Clone, Copy)]
pub struct Limits {
    pub depth: usize,
    pub calls: usize,
    pub bytes: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            depth: 4,
            calls: 64,
            bytes: 1048576,
        }
    }
}
const INVALID: &str = "undecodable";

fn arguments(c: Contract, sel: &str, data: &[u8]) -> Result<V> {
    use Contract::*;
    let (name, fields) = match (c, sel) {
        (Token, "0x095ea7b3") => ("approve", "spender amount"),
        (Wrapped, "0xd0e30db0") => ("deposit", ""),
        (Wrapped, "0x2e1a7d4d") => ("withdraw", "amount"),
        (Router, "0x414bf389" | "0xdb3e2198") => (
            if sel == "0x414bf389" {
                "exactInputSingle"
            } else {
                "exactOutputSingle"
            },
            "tokenIn tokenOut fee recipient deadline amount bound sqrtPriceLimitX96",
        ),
        (Manager(Mint::Fee), "0x88316456") => (
            "mint",
            "token0 token1 fee tickLower tickUpper amount0Desired amount1Desired amount0Min amount1Min recipient deadline",
        ),
        (Manager(Mint::Spacing), "0x6d70c415") => (
            "mint",
            "token0 token1 tickSpacing tickLower tickUpper amount0Desired amount1Desired amount0Min amount1Min recipient deadline",
        ),
        (Manager(Mint::Slipstream), "0xb5007d1f") => (
            "mint",
            "token0 token1 tickSpacing tickLower tickUpper amount0Desired amount1Desired amount0Min amount1Min recipient deadline sqrtPriceX96",
        ),
        (Manager(_), "0x219f5d17") => (
            "increaseLiquidity",
            "tokenId amount0Desired amount1Desired amount0Min amount1Min deadline",
        ),
        (Manager(_), "0x0c49ccbe") => (
            "decreaseLiquidity",
            "tokenId liquidity amount0Min amount1Min deadline",
        ),
        (Manager(_), "0xfc6f7865") => ("collect", "tokenId recipient amount0Max amount1Max"),
        (Manager(_), "0x42966c68") => ("burn", "tokenId"),
        _ => return Err("unknown-selector"),
    };
    if data.len() != fields.split_whitespace().count() * 32 {
        return Err(INVALID);
    }
    let mut args = object! {name:name};
    if name == "mint" {
        for field in ["fee", "tickSpacing", "sqrtPriceX96"] {
            args[field] = V::Null
        }
    }
    if matches!(c, Router) {
        args["mode"] = if name == "exactInputSingle" {
            "exact-in"
        } else {
            "exact-out"
        }
        .into()
    }
    for (field, word) in fields.split_whitespace().zip(data.chunks_exact(32)) {
        let n = U256::from_be_slice(word);
        args[field] = match field {
            "token0" | "token1" | "tokenIn" | "tokenOut" | "recipient" | "spender"
                if n.bit_len() <= 160 =>
            {
                Address::from_slice(&word[12..]).to_checksum(None).into()
            }
            "token0" | "token1" | "tokenIn" | "tokenOut" | "recipient" | "spender" => {
                return Err(INVALID);
            }
            "fee" if n.bit_len() <= 24 => n.to::<u32>().into(),
            "fee" => return Err(INVALID),
            "tickSpacing" | "tickLower" | "tickUpper" => {
                let pad = if word[29] & 128 == 0 { 0 } else { 255 };
                if word[..29].iter().any(|&x| x != pad) {
                    return Err(INVALID);
                }
                i32::from_be_bytes([pad, word[29], word[30], word[31]]).into()
            }
            "sqrtPriceX96" | "sqrtPriceLimitX96" if n.bit_len() > 160 => return Err(INVALID),
            "liquidity" | "amount0Max" | "amount1Max" if n.bit_len() > 128 => return Err(INVALID),
            _ => n.to_string().into(),
        };
    }
    Ok(args)
}
fn charge(limits: &mut Limits, n: usize) -> Result<()> {
    limits.bytes = limits.bytes.checked_sub(n).ok_or("too-many-bytes")?;
    Ok(())
}
// Slice only after validating the entire directory. Aliases consume budget on every reference.
fn children<'a>(data: &'a [u8], limits: &mut Limits) -> Result<Vec<&'a [u8]>> {
    let word = |offset: usize| -> Result<usize> {
        let n = U256::from_be_slice(
            data.get(offset..)
                .and_then(|s| s.get(..32))
                .ok_or(INVALID)?,
        );
        if n.bit_len() > 53 {
            return Err(INVALID);
        }
        usize::try_from(n).map_err(|_| INVALID)
    };
    let start = word(0)?;
    let count = word(start)?;
    if count > limits.calls {
        return Err("too-many-calls");
    }
    let slots = start + 32;
    if count > (data.len() - slots) / 32 {
        return Err(INVALID);
    }
    (0..count)
        .map(|i| {
            let pos = slots.checked_add(word(slots + i * 32)?).ok_or(INVALID)?;
            let n = word(pos)?;
            let body = data[pos + 32..].get(..n).ok_or(INVALID)?;
            charge(limits, n)?;
            Ok(body)
        })
        .collect()
}
fn refuse(reason: &str, path: &V) -> V {
    object! {ok:false,refusal:{reason:reason,path:path.clone()}}
}
/// Depth-first, bounded by total calls and cumulative bytes. No recursion on calldata.
pub fn decode(registry: &Registry, chain: &str, calls: &[V], mut limits: Limits) -> V {
    let mut leaves = vec![];
    let mut path = vec![];
    let mut visit = || -> Result<()> {
        for (root, call) in calls.iter().enumerate() {
            path = vec![root];
            if limits.calls == 0 {
                return Err("too-many-calls");
            }
            let to: Address = text(&call["to"])?.parse().map_err(|_| "unknown-target")?;
            let contract = *registry
                .0
                .get(&(chain.to_owned(), to))
                .ok_or("unknown-target")?;
            let data = text(&call["data"])?.strip_prefix("0x").ok_or(INVALID)?;
            if data.len() / 2 > limits.bytes {
                return Err("too-many-bytes");
            }
            let bytes = hex::decode(data).map_err(|_| INVALID)?;
            let value = natural(&call["value"])?;
            if value.bits() > 256 {
                return Err(INVALID);
            }
            let mut stack = vec![(bytes.as_slice(), path.clone())];
            while let Some((data, here)) = stack.pop() {
                path = here;
                limits.calls = limits.calls.checked_sub(1).ok_or("too-many-calls")?;
                charge(&mut limits, data.len())?;
                let (head, body) = data.split_at_checked(4).ok_or(INVALID)?;
                let selector = format!("0x{}", hex::encode(head));
                if matches!(contract, Contract::Manager(_)) && selector == "0xac9650d8" {
                    if value != 0.into() {
                        return Err("wrapper-value");
                    }
                    if path.len() > limits.depth {
                        return Err("too-deep");
                    }
                    for (i, item) in children(body, &mut limits)?.into_iter().enumerate().rev() {
                        let mut p = path.clone();
                        p.push(i);
                        stack.push((item, p))
                    }
                } else {
                    let args = arguments(contract, &selector, body)?;
                    leaves.push(object!{chain:chain,to:format!("{to:#x}"),selector:selector,name:args["name"].clone(),args:args,value:value.to_string(),path:path.clone()});
                }
            }
        }
        Ok(())
    };
    match visit() {
        Ok(()) => object! {ok:true,leaves:leaves},
        Err(e) => refuse(e, &path.into()),
    }
}

fn same(a: &V, b: &V) -> bool {
    a.as_str()
        .zip(b.as_str())
        .is_some_and(|(x, y)| x.eq_ignore_ascii_case(y))
}
fn approval(l: &V, token: &V, spender: &V, n: &V) -> bool {
    same(&l["to"], token) && same(&l["args"]["spender"], spender) && l["args"]["amount"] == *n
}
fn step(l: &V) -> V {
    let mut s = l["args"].clone();
    s.remove("recipient");
    s.remove("name");
    s
}
pub(crate) fn swaps(leaves: &[V], wallet: &V, roles: &V) -> V {
    if leaves.is_empty() {
        return refuse("unrecognised", &V::new_array());
    }
    let mut pending: Option<&V> = None;
    let mut steps = vec![];
    for (i, l) in leaves.iter().enumerate() {
        let path = &l["path"];
        let a = &l["args"];
        if roles[i].is_null() {
            return refuse("unrecognised", path);
        }
        if l["value"] != "0" {
            return refuse("native-value", path);
        }
        if a["name"] == "approve" {
            if let Some(p) = pending {
                return refuse("approval", &p["path"]);
            }
            if roles[i] != "token" {
                return refuse("unrecognised", path);
            }
            pending = Some(l);
            continue;
        }
        if roles[i] != "router"
            || !matches!(
                a["name"].as_str(),
                Some("exactInputSingle" | "exactOutputSingle")
            )
        {
            return refuse("unrecognised", path);
        }
        if !same(&a["recipient"], wallet) {
            return refuse("payee", path);
        }
        let n = if a["mode"] == "exact-in" {
            &a["amount"]
        } else {
            &a["bound"]
        };
        let Some(p) = pending.take() else {
            return refuse("approval", path);
        };
        if !approval(p, &a["tokenIn"], &l["to"], n) {
            return refuse("approval", &p["path"]);
        }
        let mut s = step(l);
        s["router"] = l["to"].clone();
        steps.push(s)
    }
    if let Some(p) = pending {
        return refuse("approval", &p["path"]);
    }
    object! {ok:true,steps:steps}
}
pub(crate) fn positions(leaves: &[V], wallet: &V, roles: &V, pools: &V) -> V {
    for (i, l) in leaves.iter().enumerate() {
        if roles[i] != "token" && roles[i] != "manager" {
            return refuse("unrecognised", &l["path"]);
        }
        if l["value"] != "0" {
            return refuse("native-value", &l["path"]);
        }
        if (roles[i] == "token") != (l["args"]["name"] == "approve") {
            return refuse("unrecognised", &l["path"]);
        }
    }
    let mut steps = vec![];
    let mut pending: Vec<&V> = vec![];
    let mut i = 0;
    while let Some(l) = leaves.get(i) {
        let a = &l["args"];
        let path = &l["path"];
        let manager = &l["to"];
        let name = a["name"].as_str();
        if name == Some("approve") {
            pending.push(l);
            i += 1;
            continue;
        }
        let mut s = step(l);
        s["manager"] = manager.clone();
        if !pending.is_empty() && !matches!(name, Some("mint" | "increaseLiquidity")) {
            return refuse("approval", &pending[0]["path"]);
        }
        let kind = match name {
            Some("mint" | "increaseLiquidity") => {
                let mint = a["name"] == "mint";
                if mint && !same(&a["recipient"], wallet) {
                    return refuse("payee", path);
                }
                if !mint && pools[i].len() != 2 {
                    return refuse("unrecognised", path);
                }
                let blame = &pending.first().copied().unwrap_or(l)["path"];
                for (j, n) in ["amount0Desired", "amount1Desired"].iter().enumerate() {
                    if a[*n] == "0" {
                        continue;
                    }
                    let token = if mint {
                        &a[if j == 0 { "token0" } else { "token1" }]
                    } else {
                        &pools[i][j]
                    };
                    let Some(k) = pending
                        .iter()
                        .position(|p| approval(p, token, manager, &a[*n]))
                    else {
                        return refuse("approval", blame);
                    };
                    pending.swap_remove(k);
                }
                if !pending.is_empty() {
                    return refuse("approval", blame);
                }
                if mint { "create" } else { "add" }
            }
            Some("collect") => {
                if !same(&a["recipient"], wallet) {
                    return refuse("payee", path);
                }
                "collect"
            }
            Some("decreaseLiquidity") => {
                let next = |j, kind: &str| {
                    leaves.get(j).filter(|x: &&V| {
                        x["to"] == *manager
                            && x["args"]["name"] == kind
                            && x["args"]["tokenId"] == a["tokenId"]
                    })
                };
                let Some(c) = next(i + 1, "collect") else {
                    return refuse("unrecognised", path);
                };
                if !same(&c["args"]["recipient"], wallet) {
                    return refuse("payee", &c["path"]);
                }
                for k in ["amount0Max", "amount1Max"] {
                    s[k] = c["args"][k].clone()
                }
                i += 1;
                if next(i + 1, "burn").is_some() {
                    i += 1;
                    "close"
                } else {
                    "decrease"
                }
            }
            _ => return refuse("unrecognised", path),
        };
        s["kind"] = kind.into();
        steps.push(s);
        i += 1
    }
    if let Some(p) = pending.first() {
        return refuse("approval", &p["path"]);
    }
    object! {ok:true,steps:steps}
}

pub enum Operation {
    Swaps,
    Positions,
}
/// Compare against the trusted review snapshot before invoking the simulation port.
/// The snapshot includes chain, from, calls (including value), bounds and allowances.
pub fn verify_confirmed(
    registry: &Registry,
    operation: Operation,
    confirmed: &V,
    request: &V,
    pool_tokens: impl Fn(&str, &str, &str) -> Option<[String; 2]>,
    simulate: impl FnOnce(V) -> Result<V>,
) -> Result<V> {
    if confirmed != request {
        return Err("changed");
    }
    let chain = text(&request["chain"])?;
    let wallet = &request["from"];
    if !address(&text(wallet)?.to_ascii_lowercase()) || chain.is_empty() {
        return Err(BAD);
    }
    let decoded = decode(registry, chain, list(&request["calls"])?, Limits::default());
    if decoded["ok"] != true {
        return Ok(decoded);
    }
    let leaves = list(&decoded["leaves"])?;
    if leaves.is_empty() {
        return Err("unrecognised");
    }
    let mut roles = vec![];
    let mut pools = vec![];
    for l in leaves {
        let to = text(&l["to"])?;
        roles.push(
            match registry
                .0
                .get(&(chain.to_owned(), to.parse().map_err(|_| BAD)?))
            {
                Some(Contract::Token) => "token",
                Some(Contract::Router) => "router",
                Some(Contract::Manager(_)) => "manager",
                _ => return Err("unrecognised"),
            },
        );
        pools.push(if l["name"] == "increaseLiquidity" {
            pool_tokens(chain, to, text(&l["args"]["tokenId"])?).map(Vec::from)
        } else {
            None
        });
    }
    let intent = match operation {
        Operation::Swaps => swaps(leaves, wallet, &roles.into()),
        Operation::Positions => positions(leaves, wallet, &roles.into(), &pools.into()),
    };
    if intent["ok"] != true {
        return Ok(intent);
    }
    let result = crate::simulate::verify(request, simulate)?;
    if result["ok"] == true && matches!(operation, Operation::Swaps) {
        let bounds = crate::simulate::swap_bounds(list(&intent["steps"])?)?;
        let refusal =
            crate::simulate::check_bounds(list(&bounds)?, list(&result["result"]["changes"])?)?;
        if !refusal.is_null() {
            return Ok(object! {ok:false,reason:"out-of-bounds",refusal:refusal});
        }
    }
    Ok(result)
}
