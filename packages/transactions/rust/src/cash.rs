//! One dollar balance over many chains: which of the user's own dollars pay for a deposit, and in what order.
//!
//! The plan moves nothing. Every leg goes from the user's wallet to the user's wallet, and is quoted, simulated and
//! signed on its own later. Part of the balance is set aside for gas: a deposit never spends it, and the gas of a chain
//! that has none is bought from it.
use std::cmp::Reverse;

/// Micro-dollars at the token's face. The caller leaves out a token that is off its peg.
pub type Micro = u128;

const BPS: u128 = 10_000;

/// The dollar token the account holds on one chain. One row for each chain.
#[derive(Clone, Debug)]
pub struct Cash {
    pub chain: String,
    /// Base units free to spend: nothing reserved for another operation or still in transit.
    pub units: u128,
    /// As read on the chain: 6 on Base, 18 on BSC.
    pub decimals: u8,
    /// Whether the wallet can pay for its own transaction there now.
    pub has_gas: bool,
}

#[derive(Clone, Debug)]
pub struct Rules {
    /// Sent on top of what must arrive, to cover the crossing's cost.
    pub margin_bps: u32,
    /// A smaller crossing is not worth its flat fee; this much is sent instead.
    pub min_cross: Micro,
    pub max_crossings: usize,
    /// Bought for a chain where the wallet has no gas.
    pub gas_top_up: Micro,
}

/// In the order they run. `micro` of a crossing is what leaves; what lands is read from the chain afterwards.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Leg {
    BuyGas {
        from: String,
        to: String,
        micro: Micro,
    },
    Cross {
        from: String,
        to: String,
        micro: Micro,
    },
    Add {
        chain: String,
        micro: Micro,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Zero, overflowing or listed twice.
    Invalid,
    /// The balance outside the gas money does not cover the deposit.
    Short,
    /// The money set aside for gas is less than the gas to buy.
    GasReserveLow,
    /// The dollars are there, on chains where the wallet cannot pay for a transaction.
    GasMissing(Vec<String>),
    /// It would take more crossings than allowed.
    Scattered,
}

struct Source {
    chain: String,
    left: Micro,
}

fn micro(cash: &Cash) -> Option<Micro> {
    let power = |n: u8| 10u128.checked_pow(n.into());
    match cash.decimals {
        d @ 6.. => Some(cash.units / power(d - 6)?),
        d => cash.units.checked_mul(power(6 - d)?),
    }
}

/// What must leave for `lands` to arrive, rounded up.
fn sent(lands: Micro, rules: &Rules) -> Option<Micro> {
    lands
        .checked_mul(BPS + u128::from(rules.margin_bps))
        .map(|n| n.div_ceil(BPS))
}

/// What arrives at least when all of `leaves` is sent, rounded down.
fn lands(leaves: Micro, rules: &Rules) -> Option<Micro> {
    leaves
        .checked_mul(BPS)
        .map(|n| n / (BPS + u128::from(rules.margin_bps)))
}

/// Plans a deposit of `need` on `target`, leaving `reserve` for gas. Dollars already there go first; then the fewest
/// crossings, and among single ones the smallest balance that covers it. C chains cost O(C log C).
pub fn plan(
    need: Micro,
    target: &str,
    cash: &[Cash],
    reserve: Micro,
    rules: &Rules,
) -> Result<Vec<Leg>, Refusal> {
    let mut chains: Vec<&str> = cash.iter().map(|c| c.chain.as_str()).collect();
    chains.sort_unstable();
    if need == 0 || chains.windows(2).any(|w| w[0] == w[1]) {
        return Err(Refusal::Invalid);
    }
    let (mut local, mut usable, mut stuck) = (0, Vec::new(), Vec::new());
    let mut target_gas = false;
    for row in cash {
        let held = micro(row).ok_or(Refusal::Invalid)?;
        if row.chain == target {
            (local, target_gas) = (held, row.has_gas);
        } else if row.has_gas {
            usable.push(Source {
                chain: row.chain.clone(),
                left: held,
            });
        } else if held > 0 {
            stuck.push(row.chain.clone());
        }
    }
    stuck.sort_unstable();
    let short = || {
        if stuck.is_empty() {
            Refusal::Short
        } else {
            Refusal::GasMissing(stuck.clone())
        }
    };
    let total = usable
        .iter()
        .try_fold(local, |sum: Micro, s| sum.checked_add(s.left))
        .ok_or(Refusal::Invalid)?;
    usable.sort_by(|a, b| (Reverse(a.left), &a.chain).cmp(&(Reverse(b.left), &b.chain)));

    let mut legs = Vec::new();
    let mut spent: Micro = 0;
    let mut kept = reserve;
    if !target_gas {
        kept = reserve
            .checked_sub(rules.gas_top_up)
            .ok_or(Refusal::GasReserveLow)?;
        let Some(source) = usable.first_mut().filter(|s| s.left >= rules.gas_top_up) else {
            let mut without = stuck.clone();
            without.push(target.into());
            without.sort_unstable();
            without.dedup();
            return Err(Refusal::GasMissing(without));
        };
        source.left -= rules.gas_top_up;
        spent += rules.gas_top_up;
        legs.push(Leg::BuyGas {
            from: source.chain.clone(),
            to: target.into(),
            micro: rules.gas_top_up,
        });
        usable.sort_by(|a, b| (Reverse(a.left), &a.chain).cmp(&(Reverse(b.left), &b.chain)));
    }

    let mut missing = need.saturating_sub(local);
    spent = spent.checked_add(need - missing).ok_or(Refusal::Invalid)?;
    let mut crossings = 0;
    while missing > 0 {
        let wanted = sent(missing, rules)
            .ok_or(Refusal::Invalid)?
            .max(rules.min_cross);
        // Largest first, so the last one that still covers the rest is the smallest that does.
        let at = usable
            .iter()
            .rposition(|s| s.left >= wanted)
            .unwrap_or_default();
        if usable
            .get(at)
            .is_none_or(|s| s.left < rules.min_cross || s.left == 0)
        {
            return Err(short());
        }
        if crossings == rules.max_crossings {
            // Too many crossings is the reason only when more of them would do.
            let rest: Micro = usable
                .iter()
                .filter(|s| s.left >= rules.min_cross)
                .filter_map(|s| lands(s.left, rules))
                .sum();
            return Err(if rest >= missing {
                Refusal::Scattered
            } else {
                short()
            });
        }
        let source = usable.remove(at);
        let leaves = source.left.min(wanted);
        let arrives = lands(leaves, rules).ok_or(Refusal::Invalid)?;
        if arrives == 0 {
            return Err(short());
        }
        missing = missing.saturating_sub(arrives);
        spent = spent.checked_add(leaves).ok_or(Refusal::Invalid)?;
        crossings += 1;
        legs.push(Leg::Cross {
            from: source.chain,
            to: target.into(),
            micro: leaves,
        });
    }
    if total.checked_sub(spent).is_none_or(|left| left < kept) {
        return Err(short());
    }
    legs.push(Leg::Add {
        chain: target.into(),
        micro: need,
    });
    Ok(legs)
}
