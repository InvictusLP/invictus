//! Input contracts come from the verified deployment snapshot, never from
//! provider-supplied event names. Reuse the protocol crate's strict ABI decoder.
use crate::{batch::*, evm::Log};
use alloy_primitives::{Address, hex, keccak256};
use invictus_carbon_events::{
    Int, Result,
    bin::unpack_amounts,
    evm::{Log as Decoded, REGISTRY},
    metric::omm::unpack_int128_pair,
};
use std::collections::BTreeMap;

const BAD: &str = "invalid event argument";
struct Args<'a>(&'a Decoded);
impl Args<'_> {
    fn addr(&self, k: &str) -> Result<Address> {
        self.0.args.get(k).and_then(|a| a.as_address()).ok_or(BAD)
    }
    fn number(&self, k: &str) -> Result<Int> {
        let a = self.0.args.get(k).ok_or(BAD)?;
        if let Some((v, _)) = a.as_int() {
            return Ok(Int::from_signed_bytes_be(&v.to_be_bytes::<32>()));
        }
        let (v, _) = a.as_uint().ok_or(BAD)?;
        Ok(Int::from_bytes_be(
            Int::from(1).sign(),
            &v.to_be_bytes::<32>(),
        ))
    }
    fn small<T: TryFrom<Int>>(&self, k: &str) -> Result<T> {
        self.number(k)?.try_into().map_err(|_| BAD)
    }
    fn word(&self, k: &str) -> Result<[u8; 32]> {
        let v = self.0.args.get(k).ok_or(BAD)?;
        if let Some((n, _)) = v.as_uint() {
            return Ok(n.to_be_bytes());
        }
        v.as_fixed_bytes().ok_or(BAD)?.0.try_into().map_err(|_| BAD)
    }
    fn tick(&self, init: bool) -> Result<Tick> {
        Ok(Tick {
            tick: self.small("tick")?,
            sqrt_price: self.number("sqrtPriceX96")?,
            liquidity: if init {
                Int::ZERO
            } else {
                self.number("liquidity")?
            },
        })
    }
    fn change(&self, delta: Int) -> Result<Action> {
        Ok(Action::Liquidity(Change {
            lower: self.small("tickLower")?,
            upper: self.small("tickUpper")?,
            delta,
        }))
    }
}
fn fee(f: u32) -> Result<Option<u32>> {
    if f & 0x800000 != 0 {
        Ok(None)
    } else {
        Ok(Some(f.checked_mul(1000).ok_or(BAD)?))
    }
}
fn currency(a: Address) -> Currency {
    if a == Address::ZERO {
        Currency::Native
    } else {
        Currency::Token(a)
    }
}
fn singleton(args: &Args<'_>, pair: &str, manager: Address) -> Result<Option<Action>> {
    let a = args.addr("currency0")?;
    let b = args.addr("currency1")?;
    let hooks = args.addr("hooks")?;
    let f = args.small::<u32>("fee")?;
    let mut d = Draft {
        fee_ppb: fee(f)?,
        ..Default::default()
    };
    let bin = pair == "pancake/infinity-bin";
    let spacing = if pair == "uniswap/v4" {
        d.extra
            .insert("hooks".into(), hex::encode_prefixed(hooks).into());
        d.extra
            .insert("shapesSwaps".into(), (hooks[19] & 12 != 0).into());
        Some(args.small::<i32>("tickSpacing")?)
    } else {
        let parameters = args.word("parameters")?;
        let mut key = [0u8; 192];
        for (word, address) in key.chunks_exact_mut(32).zip([a, b, hooks, manager]) {
            word[12..].copy_from_slice(address.as_slice())
        }
        key[156..160].copy_from_slice(&f.to_be_bytes());
        key[160..].copy_from_slice(&parameters);
        if a >= b
            || keccak256(key).0 != args.word("id")?
            || f != 0x800000 && f > if bin { 100000 } else { 1000000 }
        {
            return Err("invalid Infinity pool key");
        }
        let step = u16::from_be_bytes([parameters[28], parameters[29]]);
        if parameters[..28].iter().any(|&b| b != 0) || step == 0 || !bin && step > 32767 {
            return Err("invalid Infinity parameters");
        }
        if hooks != Address::ZERO || parameters[30..] != [0, 0] || f == 0x800000 {
            return Ok(None);
        }
        if bin {
            d.active_bin = Some(args.small("activeId")?);
            d.bin_step = Some(step);
            None
        } else {
            Some(i32::from(step))
        }
    };
    if let Some(n) = spacing {
        let t = args.tick(true)?;
        if n <= 0 || t.sqrt_price <= Int::ZERO {
            return Err(BAD);
        }
        d.tick = Some(t.tick);
        d.liquidity = Some(t.liquidity);
        d.sqrt_price = Some(t.sqrt_price);
    }
    Ok(Some(Action::Register(Box::new(Registration {
        tokens: [currency(a), currency(b)],
        initial: d,
        tick_spacing: spacing,
        hook: (hooks != Address::ZERO).then_some(hooks),
    }))))
}
fn trade(a: &Args<'_>, pair: &str) -> Result<Action> {
    let (amounts, market, fee) = match pair {
        "uniswap/v3" | "pancake/v3" | "aerodrome/slipstream" | "ramses/v3" => (
            [a.number("amount0")?, a.number("amount1")?],
            Market::Tick(a.tick(false)?),
            Fee::Pool,
        ),
        "uniswap/v4" | "pancake/infinity-cl" | "pancake/infinity-bin" => {
            let state = if pair == "pancake/infinity-bin" {
                Market::Bin(a.small("activeId")?)
            } else {
                Market::Tick(a.tick(false)?)
            };
            (
                [-a.number("amount0")?, -a.number("amount1")?],
                state,
                Fee::Event(fee(a.small("fee")?)?),
            )
        }
        "uniswap/v2" | "ramses/v2" | "aerodrome/v2" => (
            [
                a.number("amount0In")? - a.number("amount0Out")?,
                a.number("amount1In")? - a.number("amount1Out")?,
            ],
            Market::Reserves,
            Fee::Pool,
        ),
        "metric/omm" => {
            let (x, y) = unpack_int128_pair(a.word("amountDeltas")?);
            ([x.into(), y.into()], Market::Oracle, Fee::Event(None))
        }
        "ramses/dlmm" => {
            let (x, y) = unpack_amounts(a.word("amountsIn")?);
            let (u, v) = unpack_amounts(a.word("protocolFees")?);
            let (m, n) = unpack_amounts(a.word("amountsOut")?);
            (
                [Int::from(x) + u - m, Int::from(y) + v - n],
                Market::Bin(a.small("id")?),
                Fee::Event(None),
            )
        }
        _ => return Err("unsupported swap emitter"),
    };
    Ok(Action::Swap(Trade {
        amounts,
        sender: a.addr("sender")?,
        market,
        fee,
    }))
}
fn creation(
    a: &Args<'_>,
    pair: &str,
    curves: &BTreeMap<Address, bool>,
) -> Result<Option<(Address, Registration)>> {
    let mut initial = Draft::default();
    let mut spacing = None;
    let mut tokens = ["token0", "token1"];
    let child = match pair {
        "uniswap/v3" | "pancake/v3" | "aerodrome/slipstream" | "ramses/v3" => {
            let step = a.small::<i32>("tickSpacing")?;
            if step <= 0 {
                return Err(BAD);
            }
            spacing = Some(step);
            if matches!(pair, "uniswap/v3" | "pancake/v3") {
                initial.fee_ppb = Some(a.small::<u32>("fee")?.checked_mul(1000).ok_or(BAD)?)
            }
            a.addr("pool")?
        }
        "uniswap/v2" => {
            initial.fee_ppb = Some(3000000);
            a.addr("pair")?
        }
        "ramses/v2" => {
            let addr = a.addr("pair")?;
            if *curves.get(&addr).ok_or("missing Ramses curve read")? {
                return Ok(None);
            }
            addr
        }
        "aerodrome/v2" => {
            if a.0
                .args
                .get("stable")
                .and_then(|v| v.as_bool())
                .ok_or(BAD)?
            {
                initial.extra.insert("curve".into(), "stable".into());
            }
            a.addr("pool")?
        }
        "metric/omm" => a.addr("poolAddress")?,
        "ramses/dlmm" => {
            tokens = ["tokenX", "tokenY"];
            let step = a.small::<u16>("binStep")?;
            if step == 0 {
                return Err(BAD);
            }
            initial.bin_step = Some(step);
            a.addr("LBPair")?
        }
        _ => return Err("unsupported factory"),
    };
    Ok(Some((
        child,
        Registration {
            tokens: [
                Currency::Token(a.addr(tokens[0])?),
                Currency::Token(a.addr(tokens[1])?),
            ],
            initial,
            tick_spacing: spacing,
            hook: None,
        },
    )))
}
pub type Snapshot = BTreeMap<Address, String>;
fn parse(source: &str, log: &Log) -> Result<Decoded> {
    let (_, abi) = REGISTRY
        .iter()
        .find(|(k, _)| *k == source)
        .ok_or("unknown contract")?;
    let topics: Vec<_> = log.topics.iter().map(hex::encode_prefixed).collect();
    abi.decode(
        &topics.iter().map(String::as_str).collect::<Vec<_>>(),
        &hex::encode_prefixed(&log.data),
    )
}

/// Read stable flags together, before any Ramses child enters the snapshot.
/// The main decoding pass quarantines any malformed factory announcements.
pub fn ramses_pairs(sources: &Snapshot, logs: &[Log]) -> Vec<Address> {
    logs.iter()
        .filter_map(|log| {
            let source = sources.get(&log.emitter)?;
            if source != "ramses/v2/factory" {
                return None;
            }
            let event = parse(source, log).ok()?;
            if event.name != "PairCreated" {
                return None;
            }
            Args(&event).addr("pair").ok()
        })
        .collect()
}
pub struct DecodedBatch {
    pub unknown: Vec<Log>,
    pub creators: BTreeMap<String, Address>,
    pub events: Vec<Event<Action>>,
    pub quarantine: Vec<(Position, &'static str)>,
    pub sources: Snapshot,
}
/// O(n log n) for n logs. Only verified factory events extend the snapshot.
/// A caller may supply verified historical emitters in the initial snapshot.
pub fn decode(
    mut sources: Snapshot,
    mut logs: Vec<Log>,
    curves: &BTreeMap<Address, bool>,
) -> Result<DecodedBatch> {
    logs.sort_by_key(|l| l.at.revision());
    let mut events = vec![];
    let mut creators = BTreeMap::new();
    let mut quarantine = vec![];
    let mut unknown = vec![];
    for l in logs {
        let Some(source) = sources.get(&l.emitter) else {
            unknown.push(l);
            continue;
        };
        let (pair, role) = source.rsplit_once('/').ok_or("invalid source")?;
        if role == "positionManager" {
            continue;
        }
        let decoded = match parse(source, &l) {
            Ok(d) => d,
            Err("unknown contract") => return Err("unknown contract"),
            Err(reason) => {
                quarantine.push((l.at, reason));
                continue;
            }
        };
        let a = Args(&decoded);
        let mut pool = hex::encode_prefixed(l.emitter);
        if role == "poolManager"
            && !matches!(
                decoded.name.as_str(),
                "Initialize" | "Swap" | "ModifyLiquidity"
            )
        {
            continue;
        }
        if role == "poolManager" {
            pool.push(':');
            pool.push_str(&hex::encode_prefixed(a.word("id")?));
        }
        let data = match (role, decoded.name.as_str()) {
            ("factory", "PairCreated" | "PoolCreated" | "LBPairCreated") => {
                let Some((child, info)) = creation(&a, pair, curves)? else {
                    continue;
                };
                let role = if matches!(pair, "ramses/dlmm" | "uniswap/v2" | "ramses/v2") {
                    "pair"
                } else {
                    "pool"
                };
                let source = format!("{pair}/{role}");
                if sources.get(&child).is_some_and(|v| v != &source) {
                    return Err("conflicting emitter");
                }
                sources.insert(child, source);
                pool = hex::encode_prefixed(child);
                Action::Register(Box::new(info))
            }
            ("poolManager", "Initialize") => {
                let Some(action) = singleton(&a, pair, l.emitter)? else {
                    continue;
                };
                action
            }
            ("pool", "Initialize") => Action::Initialize(a.tick(true)?),
            ("pool" | "pair", "Sync") => {
                Action::Sync([a.number("reserve0")?, a.number("reserve1")?])
            }
            ("pool" | "pair" | "poolManager", "Swap") => trade(&a, pair)?,
            ("pool", "Mint" | "Burn")
                if pair.ends_with("/v3") || pair == "aerodrome/slipstream" =>
            {
                let n = a.number("amount")?;
                a.change(if decoded.name == "Burn" { -n } else { n })?
            }
            ("poolManager", "ModifyLiquidity") => a.change(a.number("liquidityDelta")?)?,
            _ => continue,
        };
        if matches!(data, Action::Register(_)) {
            creators.insert(pool.clone(), l.emitter);
        }
        events.push(Event {
            pool,
            at: l.at,
            data,
        });
    }
    Ok(DecodedBatch {
        unknown,
        creators,
        events,
        quarantine,
        sources,
    })
}
