//! What one wallet held and moved, from the whole ordered history of one position. O(events), no I/O.
use super::wallet::{amount, hex};
use invictus_data::price::decimal;
use invictus_protocols::{Int, Ratio, tick::sqrt_price_to_price};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Log {
    pub position_ref: String,
    pub block: i64,
    pub idx: i32,
    pub tx: String,
    pub at_s: i64,
    #[serde(flatten)]
    pub event: Event,
    /// Beside each event that moves an amount.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rates: Option<Rates>,
    /// Beside a transaction's first event that moves an amount. None there when its fee is not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gas: Option<Gas>,
}
/// What a transaction cost, split evenly over the positions it moved.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Gas {
    pub payer: String,
    /// In the chain's gas coin, a remainder of the split dropped.
    pub units: String,
    pub usd: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "event")]
pub enum Event {
    Transfer {
        sender: String,
        receiver: String,
    },
    IncreaseLiquidity {
        l: String,
        a0: String,
        a1: String,
    },
    DecreaseLiquidity {
        l: String,
        a0: String,
        a1: String,
    },
    Collect {
        a0: String,
        a1: String,
    },
    ModifyLiquidity {
        delta: String,
        principal: [String; 2],
        fees: [String; 2],
    },
}

impl Log {
    /// Whether it moves amounts, which have a value.
    pub fn moves(&self) -> bool {
        !matches!(self.event, Event::Transfer { .. })
    }
    fn valid(&self) -> bool {
        let n = self.position_ref.len();
        (2..=64).contains(&n)
            && n.is_multiple_of(2)
            && hex(&self.position_ref, n)
            && (n == 2 || !self.position_ref.starts_with("00"))
            && self.block >= 0
            && self.idx >= 0
            && hex(&self.tx, 64)
            && (0..=253402300799).contains(&self.at_s)
            && match &self.event {
                Event::Transfer { sender, receiver } => hex(sender, 40) && hex(receiver, 40),
                Event::IncreaseLiquidity { l, a0, a1 } | Event::DecreaseLiquidity { l, a0, a1 } => {
                    [l, a0, a1].into_iter().all(|n| amount(n))
                }
                Event::Collect { a0, a1 } => amount(a0) && amount(a1),
                Event::ModifyLiquidity {
                    delta,
                    principal,
                    fees,
                } => {
                    delta.parse::<i128>().is_ok() && principal.iter().chain(fees).all(|n| amount(n))
                }
            }
    }
}

pub fn ordered(logs: &[Log]) -> bool {
    logs.iter().all(Log::valid)
        && logs
            .windows(2)
            .all(|p| (p[0].block, p[0].idx) < (p[1].block, p[1].idx))
}

/// The prices at the end of an event's block, both read from the chain.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rates {
    /// The pool's sqrtPriceX96.
    pub sqrt: String,
    /// Per token, its dollar feed at that time in units of 10^-18. None without a feed, or where it was out of date.
    pub usd: [Option<String>; 2],
}

/// Time with a position: from its first liquidity until all of it was withdrawn, or the position was given away.
/// Liquidity added after that begins another one.
#[derive(Debug, PartialEq, Serialize)]
pub struct Holding {
    pub opened: i64,
    pub closed: Option<i64>,
    /// It came with liquidity from another owner, so what was put in is unknown.
    pub received: bool,
    /// It left with liquidity in it, so what it was worth then is unknown.
    pub given: bool,
    /// A transaction's fee is unknown. Gas someone else paid is known, and costs the holder nothing.
    pub gas_unknown: bool,
    pub moves: Vec<Move>,
}
#[derive(Debug, PartialEq, Serialize)]
pub struct Move {
    pub kind: &'static str,
    /// The pool's token, or `GAS`.
    pub token: usize,
    /// Positive into the position, negative out of it, and positive for gas; `usd` has the same sign.
    pub amount: String,
    pub usd: Option<String>,
    pub block: i64,
    pub idx: i32,
    pub tx: String,
    pub at_s: i64,
}

/// The `Move::token` of the chain's gas coin.
pub const GAS: usize = 2;

/// A token's dollar price: its own feed, or the pool's price in the other token times that token's feed.
fn price(rates: &Rates, token: usize, decimals: [u8; 2]) -> Option<Ratio> {
    let feed = |i: usize| feed_price(rates.usd[i].as_ref()?);
    if let Some(usd) = feed(token) {
        return Some(usd);
    }
    let other = feed(1 - token)?;
    let pool = sqrt_price_to_price(rates.sqrt.parse().ok()?, decimals[0], decimals[1]).ok()?;
    let (n, d) = match token {
        0 => (pool.numerator, pool.denominator),
        _ => (pool.denominator, pool.numerator),
    };
    Ratio::scaled(n * other.numerator, d * other.denominator, 0, 0).ok()
}
fn feed_price(usd: &str) -> Option<Ratio> {
    Ratio::scaled(usd.parse().ok()?, 1.into(), 0, 18).ok()
}
/// What an amount of a coin with its own feed is worth.
pub fn fed(units: &str, usd: &str, decimals: u8) -> Option<String> {
    worth(&units.parse().ok()?, feed_price(usd)?, decimals)
}
fn usd(units: &Int, log: &Log, token: usize, decimals: Option<[u8; 2]>) -> Option<String> {
    let decimals = decimals?;
    let price = price(log.rates.as_ref()?, token, decimals)?;
    worth(units, price, decimals[token])
}
/// Dollars to 18 places, a remainder rounded up.
fn worth(units: &Int, price: Ratio, decimals: u8) -> Option<String> {
    let value = Ratio::scaled(units * price.numerator, price.denominator, 0, decimals).ok()?;
    Some(decimal(&value, 18))
}

/// None when an amount is not one. `decimals` is None while a token's is unknown: nothing is valued then.
pub fn holdings(logs: &[Log], wallet: &str, decimals: Option<[u8; 2]>) -> Option<Vec<Holding>> {
    let mut out: Vec<Holding> = vec![];
    let zero = Int::ZERO;
    let mut liquidity = Int::ZERO;
    // Withdrawn and not yet collected, by anyone. It leaves the position when it is; a collection beyond it is fees.
    let mut owed = [Int::ZERO, Int::ZERO];
    let (mut mine, mut open) = (false, false);
    // The transaction being read, and its fee until a holding has it.
    let mut tx = "";
    let mut fee = None;
    for (i, log) in logs.iter().enumerate() {
        if log.moves() && tx != log.tx {
            tx = &log.tx;
            fee = Some(log.gas.as_ref());
        }
        let push = |holding: &mut Holding, kind, token, units: &Int, out: bool| {
            if units > &zero {
                let sign = if out { "-" } else { "" };
                holding.moves.push(Move {
                    kind,
                    token,
                    amount: format!("{sign}{units}"),
                    usd: usd(units, log, token, decimals).map(|v| format!("{sign}{v}")),
                    block: log.block,
                    idx: log.idx,
                    tx: log.tx.clone(),
                    at_s: log.at_s,
                });
            }
        };
        // A holding is known by its second, so one that begins again within it goes on.
        let begin = |out: &mut Vec<Holding>, received| match out.last_mut() {
            Some(last) if last.opened == log.at_s => {
                last.closed = None;
                last.received |= received;
            }
            _ => out.push(Holding {
                opened: log.at_s,
                closed: None,
                received,
                given: false,
                gas_unknown: false,
                moves: vec![],
            }),
        };
        let amounts = |a0: &String, a1: &String| Some([a0.parse().ok()?, a1.parse().ok()?]);
        match &log.event {
            Event::Transfer { sender, receiver } => {
                // v4 burns the NFT just before it settles the final withdrawal in the same transaction.
                if receiver == "0000000000000000000000000000000000000000"
                    && logs.get(i + 1).is_some_and(|next| {
                        next.tx == log.tx && matches!(next.event, Event::ModifyLiquidity { .. })
                    })
                {
                    continue;
                }
                let given = receiver == wallet;
                if given == mine || sender == receiver {
                    continue;
                }
                if open {
                    let last = out.last_mut()?;
                    last.closed = Some(log.at_s);
                    last.given = true;
                }
                mine = given;
                open = mine && (liquidity > zero || owed.iter().any(|v| v > &zero));
                if open {
                    begin(&mut out, true);
                }
            }
            Event::ModifyLiquidity {
                delta,
                principal,
                fees,
            } => {
                let delta = delta.parse::<i128>().ok()?;
                liquidity += delta;
                if mine && !open && delta > 0 {
                    begin(&mut out, false);
                    open = true;
                }
                if mine {
                    let last = out.last_mut()?;
                    let kind = if delta < 0 {
                        "remove"
                    } else if !last.received && last.moves.is_empty() {
                        "open"
                    } else {
                        "add"
                    };
                    for token in 0..2 {
                        push(
                            last,
                            kind,
                            token,
                            &principal[token].parse().ok()?,
                            delta < 0,
                        );
                        push(last, "claim", token, &fees[token].parse().ok()?, true);
                    }
                }
            }
            Event::IncreaseLiquidity { l, a0, a1 } => {
                let added: [Int; 2] = amounts(a0, a1)?;
                liquidity += l.parse::<Int>().ok()?;
                if mine && !open {
                    begin(&mut out, false);
                    open = true;
                }
                if mine {
                    let last = out.last_mut()?;
                    let first = !last.received && last.moves.is_empty();
                    for (token, units) in added.iter().enumerate() {
                        push(
                            last,
                            if first { "open" } else { "add" },
                            token,
                            units,
                            false,
                        );
                    }
                }
            }
            Event::DecreaseLiquidity { l, a0, a1 } => {
                let removed: [Int; 2] = amounts(a0, a1)?;
                liquidity -= l.parse::<Int>().ok()?;
                for (token, units) in removed.iter().enumerate() {
                    owed[token] += units;
                }
            }
            Event::Collect { a0, a1 } => {
                let taken: [Int; 2] = amounts(a0, a1)?;
                for (token, units) in taken.iter().enumerate() {
                    let principal = units.min(&owed[token]).clone();
                    let fees = units - &principal;
                    owed[token] -= &principal;
                    // Fees taken after the withdrawal still belong to the holding that earned them.
                    if mine && let Some(last) = out.last_mut() {
                        push(last, "remove", token, &principal, true);
                        push(last, "claim", token, &fees, true);
                    }
                }
            }
        }
        if liquidity < zero {
            return None;
        }
        if mine
            && log.moves()
            && let Some(last) = out.last_mut()
            && let Some(gas) = fee.take()
        {
            match gas {
                None => last.gas_unknown = true,
                Some(gas) if gas.payer == wallet && gas.units != "0" => last.moves.push(Move {
                    kind: "gas",
                    token: GAS,
                    amount: gas.units.clone(),
                    usd: gas.usd.clone(),
                    block: log.block,
                    idx: log.idx,
                    tx: log.tx.clone(),
                    at_s: log.at_s,
                }),
                Some(_) => {}
            }
        }
        let emptied = matches!(
            log.event,
            Event::DecreaseLiquidity { .. } | Event::Collect { .. } | Event::ModifyLiquidity { .. }
        ) && liquidity == zero
            && owed.iter().all(|v| v == &zero);
        if open && emptied {
            out.last_mut()?.closed = Some(log.at_s);
            open = false;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "me";
    /// One WETH-like token at $2,000 against a 6-decimal dollar: sqrt(2000e6/1e18) x 2^96.
    const SQRT: &str = "3543191142285914205922034";

    fn run(events: Vec<Event>, rates: Option<Rates>) -> Vec<Holding> {
        let logs: Vec<_> = events
            .into_iter()
            .enumerate()
            .map(|(i, event)| Log {
                position_ref: "01".into(),
                block: i as i64,
                idx: 0,
                tx: i.to_string(),
                at_s: i as i64,
                event,
                rates: rates.clone(),
                gas: None,
            })
            .collect();
        holdings(&logs, ME, Some([18, 6])).unwrap()
    }
    fn give(from: &str, to: &str) -> Event {
        Event::Transfer {
            sender: from.into(),
            receiver: to.into(),
        }
    }
    fn add(l: u128, a0: u128, a1: u128) -> Event {
        Event::IncreaseLiquidity {
            l: l.to_string(),
            a0: a0.to_string(),
            a1: a1.to_string(),
        }
    }
    fn remove(l: u128, a0: u128, a1: u128) -> Event {
        Event::DecreaseLiquidity {
            l: l.to_string(),
            a0: a0.to_string(),
            a1: a1.to_string(),
        }
    }
    fn collect(a0: u128, a1: u128) -> Event {
        Event::Collect {
            a0: a0.to_string(),
            a1: a1.to_string(),
        }
    }
    fn brief(rows: &[Holding]) -> Vec<String> {
        rows.iter()
            .map(|h| {
                let moves: Vec<_> = h
                    .moves
                    .iter()
                    .map(|m| format!("{}{}:{}", m.kind, m.token, m.amount))
                    .collect();
                format!(
                    "{}-{:?} {}{} {}",
                    h.opened,
                    h.closed,
                    u8::from(h.received),
                    u8::from(h.given),
                    moves.join(" ")
                )
            })
            .collect()
    }

    #[test]
    fn a_v4_burn_settles_after_the_nft_is_destroyed() {
        let zero = "0".repeat(40);
        let change = |l: &str, fees: &str| Event::ModifyLiquidity {
            delta: l.into(),
            principal: ["11".into(), "7".into()],
            fees: [fees.into(), "0".into()],
        };
        let logs = [
            give(&zero, ME),
            change("8", "0"),
            give(ME, &zero),
            change("-8", "2"),
        ]
        .into_iter()
        .enumerate()
        .map(|(i, event)| Log {
            event,
            position_ref: "01".into(),
            block: (i / 2) as i64,
            idx: i as i32,
            tx: (i / 2).to_string(),
            at_s: (i / 2) as i64,
            gas: None,
            rates: None,
        })
        .collect::<Vec<_>>();
        assert_eq!(
            brief(&holdings(&logs, ME, None).unwrap()),
            ["0-Some(1) 00 open0:11 open1:7 remove0:-11 claim0:-2 remove1:-7"]
        );
    }

    #[test]
    fn gas_is_the_holders_only_when_they_paid_it() {
        let gas = |payer: &str| {
            Some(Gas {
                payer: payer.into(),
                units: "21".into(),
                usd: fed("21", "2000000000000000000", 0),
            })
        };
        // One transaction mints and adds, another withdraws and collects; a third has no known fee.
        let rows = [
            ("a", give("0", ME), None),
            ("a", add(5, 7, 0), gas(ME)),
            ("b", add(1, 1, 0), gas("relayer")),
            ("c", remove(6, 8, 0), gas(ME)),
            ("c", collect(8, 0), None),
            ("d", add(4, 6, 0), None),
        ];
        let logs: Vec<_> = rows
            .into_iter()
            .zip(0..)
            .map(|((tx, event, gas), idx)| Log {
                position_ref: "01".into(),
                block: idx.into(),
                idx,
                tx: tx.into(),
                at_s: idx.into(),
                event,
                rates: None,
                gas,
            })
            .collect();
        let held = holdings(&logs, ME, None).unwrap();
        assert_eq!(
            brief(&held),
            [
                "1-Some(4) 00 open0:7 gas2:21 add0:1 gas2:21 remove0:-8",
                "5-None 00 open0:6"
            ]
        );
        assert_eq!(held[0].moves[1].usd.as_deref(), Some("42"));
        assert_eq!((held[0].gas_unknown, held[1].gas_unknown), (false, true));
    }

    #[test]
    fn a_position_refilled_within_a_second_is_one_holding() {
        let events = [add(5, 7, 0), remove(5, 7, 0), collect(7, 0), add(4, 6, 0)];
        let logs: Vec<_> = [give("0", ME)]
            .into_iter()
            .chain(events)
            .zip(0..)
            .map(|(event, idx)| Log {
                position_ref: "01".into(),
                block: 1,
                idx,
                tx: String::new(),
                at_s: 9,
                event,
                rates: None,
                gas: None,
            })
            .collect();
        assert_eq!(
            brief(&holdings(&logs, ME, None).unwrap()),
            ["9-None 00 open0:7 remove0:-7 add0:6"]
        );
    }

    #[test]
    fn an_emptied_position_is_closed_and_new_liquidity_opens_another() {
        let rows = run(
            vec![
                give("0", ME),
                add(10, 100, 50),
                add(1, 10, 0),
                collect(3, 0),
                remove(11, 90, 60),
                collect(40, 0),
                collect(52, 61),
                // Dust that accrued before the withdrawal.
                collect(0, 1),
                add(5, 7, 0),
                remove(5, 0, 6),
            ],
            None,
        );
        assert_eq!(
            brief(&rows),
            [
                "1-Some(6) 00 open0:100 open1:50 add0:10 claim0:-3 remove0:-40 remove0:-50 claim0:-2 remove1:-60 claim1:-1 claim1:-1",
                // Withdrawn but not collected: the money is still in the position.
                "8-None 00 open0:7",
            ]
        );
        assert!(rows.iter().flat_map(|h| &h.moves).all(|m| m.usd.is_none()));
    }

    #[test]
    fn a_position_from_or_to_someone_else_has_no_known_capital_or_exit() {
        let rows = run(
            vec![
                give("0", "other"),
                add(10, 100, 0),
                give("other", ME),
                add(1, 5, 0),
                give(ME, ME),
                give(ME, "other"),
                remove(11, 99, 0),
                collect(99, 0),
                // Empty when it comes back, so what follows is the owner's own.
                give("other", ME),
                add(2, 8, 0),
            ],
            None,
        );
        assert_eq!(brief(&rows), ["2-Some(5) 11 add0:5", "9-None 00 open0:8"]);
    }

    #[test]
    fn a_move_is_worth_its_own_feed_or_the_pool_price_in_the_other_token() {
        let value = |usd: [Option<&str>; 2]| {
            let rates = Rates {
                sqrt: SQRT.into(),
                usd: usd.map(|v| v.map(str::to_owned)),
            };
            let rows = run(
                vec![
                    give("0", ME),
                    add(1, 10u128.pow(18) / 2, 3_000_000),
                    remove(1, 0, 1),
                    collect(0, 1),
                ],
                Some(rates),
            );
            rows[0]
                .moves
                .iter()
                .map(|m| m.usd.clone())
                .collect::<Vec<_>>()
        };
        let text = |v: &str| Some(v.to_owned());
        let both = value([Some("2500000000000000000000"), Some("999000000000000000")]);
        assert_eq!(both, [text("1250"), text("2.997"), text("-0.000000999")]);
        // Half an ether at the pool's price, just under 2,000 dollars for its rounded square root.
        let derived = value([None, Some("1000000000000000000")]);
        assert_eq!(derived[..2], [text("1000"), text("3")]);
        let inverse = value([Some("2000000000000000000000"), None]);
        assert_eq!(inverse[..2], [text("1000"), text("3.000000000000000001")]);
        assert_eq!(value([None, None]), [None, None, None]);
    }
}
