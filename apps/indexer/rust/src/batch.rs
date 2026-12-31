//! Synchronous dispatch of verified, decoded events. The caller owns the
//! chain-specific snapshot. No draft escapes a failed batch.
use crate::fork::Hash;
use alloy_primitives::Address;
use invictus_protocols::{Int, Result, tick::in_range};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Position {
    pub height: u64,
    pub index: u32,
    pub block_hash: Hash,
    pub tx: Hash,
    pub tx_index: u32,
    pub time_ms: u64,
}
impl Position {
    pub fn revision(&self) -> u128 {
        (u128::from(self.height) << 32) | u128::from(self.index)
    }
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Draft {
    pub sqrt_price: Option<Int>,
    pub tick: Option<i32>,
    pub liquidity: Option<Int>,
    pub reserves: Option<[Int; 2]>,
    pub active_bin: Option<i32>,
    pub bin_step: Option<u16>,
    pub fee_ppb: Option<u32>,
    pub extra: serde_json::Map<String, serde_json::Value>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Currency {
    Native,
    Token(Address),
}
#[derive(Clone, Debug)]
pub struct Registration {
    pub tokens: [Currency; 2],
    pub tick_spacing: Option<i32>,
    pub hook: Option<Address>,
    pub initial: Draft,
}
#[derive(Clone, Debug)]
pub struct Tick {
    pub sqrt_price: Int,
    pub tick: i32,
    pub liquidity: Int,
}
impl Tick {
    fn apply(self, d: &mut Draft) {
        d.sqrt_price = Some(self.sqrt_price);
        d.tick = Some(self.tick);
        d.liquidity = Some(self.liquidity);
    }
}
#[derive(Clone, Debug)]
pub struct Change {
    pub lower: i32,
    pub upper: i32,
    pub delta: Int,
}
#[derive(Clone, Debug)]
pub enum Market {
    Tick(Tick),
    Reserves,
    Bin(u32),
    Oracle,
}
#[derive(Clone, Debug)]
pub enum Fee {
    Pool,
    Event(Option<u32>),
}
#[derive(Clone, Debug)]
pub struct Trade {
    pub amounts: [Int; 2],
    pub sender: Address,
    pub market: Market,
    pub fee: Fee,
}
#[derive(Clone, Debug)]
pub enum Action {
    Register(Box<Registration>),
    Initialize(Tick),
    Sync([Int; 2]),
    Liquidity(Change),
    Swap(Trade),
}
#[derive(Clone, Debug)]
pub struct Event<T> {
    pub pool: String,
    pub at: Position,
    pub data: T,
}
#[derive(Debug)]
pub struct Swap {
    pub amounts: [Int; 2],
    pub sender: Address,
    pub fee_ppb: Option<u32>,
    pub after: Draft,
}
#[derive(Default, Debug)]
pub struct Batch {
    pub registered: Vec<Event<Registration>>,
    pub liquidity: Vec<Event<Change>>,
    pub reserves: Vec<Event<[Int; 2]>>,
    pub swaps: Vec<Event<Swap>>,
    pub skipped: usize,
    pub touched: BTreeMap<String, (Position, Draft)>,
}

/// O(n log(n + p)) time for n events and p loaded pools. Only touched pools
/// enter the output, including a pool whose only event was a zero burn.
pub fn transform(
    mut loaded: BTreeMap<String, Draft>,
    mut events: Vec<Event<Action>>,
) -> Result<Batch> {
    let mut out = Batch::default();
    let mut added = std::collections::BTreeSet::new();
    events.sort_by_key(|e| e.at.revision());
    for Event { pool, at, data } in events {
        if let Action::Register(info) = data {
            if !added.insert(pool.clone()) {
                return Err("pool registered twice");
            }
            loaded.insert(pool.clone(), info.initial.clone());
            out.registered.push(Event {
                pool: pool.clone(),
                at: at.clone(),
                data: *info,
            });
        } else {
            let d = loaded
                .get_mut(&pool)
                .ok_or("pool was not loaded or registered")?;
            match data {
                Action::Register(_) => return Err("unexpected registration"),
                Action::Initialize(t) => t.apply(d),
                Action::Sync(pair) => {
                    d.reserves = Some(pair.clone());
                    out.reserves.push(Event {
                        pool: pool.clone(),
                        at: at.clone(),
                        data: pair,
                    });
                }
                Action::Liquidity(c) => {
                    if c.delta != Int::ZERO {
                        if let (Some(t), Some(l)) = (d.tick, d.liquidity.as_mut())
                            && in_range(t, c.lower, c.upper)
                        {
                            *l += &c.delta;
                        }
                        out.liquidity.push(Event {
                            pool: pool.clone(),
                            at: at.clone(),
                            data: c,
                        });
                    }
                }
                Action::Swap(Trade {
                    amounts,
                    sender,
                    market,
                    fee,
                }) => {
                    let emit = match market {
                        Market::Tick(t) => {
                            t.apply(d);
                            true
                        }
                        Market::Reserves => {
                            if d.reserves.is_none() {
                                return Err("swap before Sync");
                            }
                            true
                        }
                        Market::Bin(id) => {
                            if d.bin_step.is_some() {
                                d.active_bin = Some(id.try_into().map_err(|_| "bin id overflow")?);
                                true
                            } else {
                                false
                            }
                        }
                        Market::Oracle => {
                            amounts[0] != Int::ZERO
                                && amounts[1] != Int::ZERO
                                && amounts[0].sign() != amounts[1].sign()
                        }
                    };
                    if emit {
                        let fee_ppb = match fee {
                            Fee::Pool => d.fee_ppb,
                            Fee::Event(f) => f,
                        };
                        out.swaps.push(Event {
                            pool: pool.clone(),
                            at: at.clone(),
                            data: Swap {
                                amounts,
                                sender,
                                fee_ppb,
                                after: d.clone(),
                            },
                        });
                    } else {
                        out.skipped += 1
                    }
                }
            }
        }
        let draft = loaded.get(&pool).ok_or("missing touched pool")?;
        out.touched.insert(pool, (at, draft.clone()));
    }
    Ok(out)
}
