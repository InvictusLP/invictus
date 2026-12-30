use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
mod programs;
#[cfg(test)]
mod tests;
use programs::*;
const MAL: &str = "malformed";
const UNKNOWN: &str = "unknown-program";
pub fn wire_digest(wire: &[u8]) -> String {
    hex::encode(Sha256::digest(wire))
}
pub fn registry(addresses: &[V]) -> Result<HashSet<&str>> {
    let mut set = HashSet::new();
    for a in addresses {
        if !set.insert(text(a)?) {
            return Err("program registered twice");
        }
    }
    Ok(set)
}
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (v, rest) = self.0.split_at_checked(n).ok_or(MAL)?;
        self.0 = rest;
        Ok(v)
    }
    fn byte(&mut self) -> Result<usize> {
        Ok(self.take(1)?[0] as usize)
    }
    fn count(&mut self) -> Result<usize> {
        let mut n = 0;
        for shift in [0, 7, 14] {
            let x = self.byte()?;
            if (shift != 0 && x == 0) || (shift == 14 && x > 3) {
                return Err(MAL);
            }
            n |= (x & 127) << shift;
            if x < 128 {
                return Ok(n);
            }
        }
        Err(MAL)
    }
    fn vector(&mut self) -> Result<&'a [u8]> {
        let n = self.count()?;
        self.take(n)
    }
}
fn key(bytes: &[u8]) -> String {
    bs58::encode(bytes).into_string()
}
/// One packet, legacy or version zero. Resolve indexes only after rejecting lookup tables.
pub fn decode(wire: &[u8], allowed: &HashSet<&str>) -> V {
    let mut index = None;
    let mut read = || -> Result<Vec<V>> {
        if wire.len() > 1232 {
            return Err(MAL);
        }
        let mut r = Reader(wire);
        let signatures = r.count()?;
        r.take(signatures * 64)?;
        let version = r.byte()?;
        let required = if version == 128 { r.byte()? } else { version };
        let signed = r.byte()?;
        let unsigned = r.byte()?;
        let count = r.count()?;
        if version > 128
            || required != signatures
            || signed >= required
            || required + unsigned > count
        {
            return Err(MAL);
        }
        let keys: Vec<_> = r.take(count * 32)?.chunks_exact(32).map(key).collect();
        r.take(32)?;
        let n = r.count()?;
        let mut instructions = vec![];
        for _ in 0..n {
            instructions.push((r.byte()?, r.vector()?, r.vector()?))
        }
        if version == 128 && r.count()? != 0 {
            return Err("lookup-table");
        }
        if !r.0.is_empty() {
            return Err(MAL);
        }
        if n > 64 {
            return Err("too-many-instructions");
        }
        let mut leaves = vec![];
        for (i, (id, indices, data)) in instructions.into_iter().enumerate() {
            index = Some(i);
            let program = keys.get(id).ok_or(MAL)?;
            let accounts = indices
                .iter()
                .map(|&j| keys.get(j as usize).map(String::as_str).ok_or(MAL))
                .collect::<Result<Vec<_>>>()?;
            if !allowed.contains(program.as_str()) {
                return Err(UNKNOWN);
            }
            let (name, args) = instruction(program, &accounts, data)?;
            leaves.push(object! {program:program.as_str(),name:name,args:args,index:i});
        }
        Ok(leaves)
    };
    match read() {
        Ok(leaves) => object! {ok:true,leaves:leaves},
        Err(e) => object! {ok:false,refusal:{reason:e,index:index}},
    }
}
mod intent;
mod verify;
pub(crate) use intent::intent;
#[cfg(test)]
pub(crate) use verify::account;
pub(crate) use verify::verify;
pub use verify::{simulation, token_account};
#[derive(Clone, Copy, PartialEq)]
pub enum Act {
    Swap,
    Liquidity,
}
#[derive(Clone, Copy)]
pub struct ActiveBin {
    pub id: i32,
    pub max_slippage: u32,
}
pub struct Confirmation<'a> {
    pub bound: &'a V,
    /// The exact input of a swap, in base units. None for a liquidity act.
    pub amount_in: Option<&'a str>,
    /// Where the pool's active bin may stand for a Meteora DLMM add. None for any other act.
    pub active_bin: Option<ActiveBin>,
    /// The base fee for the whole message, including all required signatures.
    pub base_lamports: u64,
    pub confirmed_lamports: u64,
    pub cap_lamports: u64,
    /// None explicitly requires the DAMM program sentinel (no referral).
    pub referral: Option<&'a str>,
}

#[derive(Debug, PartialEq)]
pub enum ReviewError {
    Invalid(&'static str),
    Decode(V),
    Intent(V),
    Simulation(&'static str),
    DuplicateLimit,
    DuplicatePrice,
    MissingLimit,
    ReferralMismatch,
    AmountInMismatch,
    UnsyncedFunding,
    ActiveBinOutsideBound,
    AboveCap { lamports: u128 },
    FeeChanged { lamports: u64 },
}

impl From<&'static str> for ReviewError {
    fn from(reason: &'static str) -> Self {
        Self::Invalid(reason)
    }
}

type Review<T> = std::result::Result<T, ReviewError>;

fn priority_fee(price: u64, units: u32) -> u128 {
    // Legacy and v0 messages use the runtime's clamped limit, not actual units consumed.
    (u128::from(price) * u128::from(units.min(1_400_000))).div_ceil(1_000_000)
}

// O(instructions), with exactly one value per compute budget setting.
fn fee(leaves: &[V], confirmation: &Confirmation<'_>) -> Review<u64> {
    let mut price = None;
    let mut limit = None;
    for ix in leaves.iter().filter(|ix| ix["program"] == BUDGET) {
        match text(&ix["name"])? {
            "setComputeUnitLimit" => {
                let n = ix["args"]["units"].as_u32().ok_or(BAD)?;
                if limit.replace(n).is_some() {
                    return Err(ReviewError::DuplicateLimit);
                }
            }
            "setComputeUnitPrice" => {
                let n = text(&ix["args"]["microLamports"])?
                    .parse::<u64>()
                    .map_err(|_| BAD)?;
                if price.replace(n).is_some() {
                    return Err(ReviewError::DuplicatePrice);
                }
            }
            _ => return Err(ReviewError::Invalid("unknown-budget")),
        }
    }
    let priority = match price {
        None | Some(0) => 0,
        Some(p) => priority_fee(p, limit.ok_or(ReviewError::MissingLimit)?),
    };
    let total = u128::from(confirmation.base_lamports) + priority;
    let over = ReviewError::AboveCap { lamports: total };
    let lamports = u64::try_from(total).map_err(|_| over)?;
    if lamports > confirmation.cap_lamports {
        return Err(ReviewError::AboveCap { lamports: total });
    }
    if lamports != confirmation.confirmed_lamports {
        return Err(ReviewError::FeeChanged { lamports });
    }
    Ok(lamports)
}

// SOL sent to the swap's input account is part of the input only once a later sync wraps it.
fn synced(leaves: &[V]) -> bool {
    let last = leaves
        .iter()
        .rposition(|ix| ix["program"] == SYSTEM && ix["name"] == "transfer");
    last.is_none_or(|i| {
        leaves[i..]
            .iter()
            .any(|ix| ix["program"] == TOKEN && ix["name"] == "syncNative")
    })
}

// Every active bin the instruction accepts must lie inside the confirmed range.
fn active_bin(leaves: &[V], confirmed: Option<ActiveBin>) -> Review<()> {
    let add = leaves
        .iter()
        .find(|ix| ix["program"] == DLMM && ix["name"] == "addLiquidityByStrategy2");
    let within = match (add, confirmed) {
        (None, None) => true,
        (Some(ix), Some(bin)) => {
            let id = ix["args"]["activeId"].as_i32().ok_or(BAD)?;
            let slippage = ix["args"]["maxActiveBinSlippage"].as_i32().ok_or(BAD)?;
            let reach = i64::from(id.abs_diff(bin.id)) + i64::from(slippage);
            slippage >= 0 && reach <= i64::from(bin.max_slippage)
        }
        _ => false,
    };
    if within {
        Ok(())
    } else {
        Err(ReviewError::ActiveBinOutsideBound)
    }
}

/// Registry and wallet come from the caller's trusted review context.
pub fn review(
    act: Act,
    wire: &[u8],
    allowed: &HashSet<&str>,
    wallet: &str,
    confirmation: Confirmation<'_>,
    simulate: impl FnOnce(V) -> Result<V>,
) -> Review<V> {
    let decoded = decode(wire, allowed);
    if decoded["ok"] != true {
        return Err(ReviewError::Decode(decoded["refusal"].clone()));
    }
    let leaves = list(&decoded["leaves"])?;
    let read = intent(act, leaves, wallet)?;
    if read["ok"] != true {
        return Err(ReviewError::Intent(read["reason"].clone()));
    }
    let (field, name) = if act == Act::Swap {
        ("swap", "swap")
    } else {
        ("intent", "liquidity")
    };
    let referral = leaves
        .iter()
        .find(|ix| ix["program"] == DAMM && ix["name"] == "swap")
        .and_then(|ix| ix["args"]["referralAccount"].as_str());
    if referral != confirmation.referral {
        return Err(ReviewError::ReferralMismatch);
    }
    if read["swap"]["amountIn"].as_str() != confirmation.amount_in {
        return Err(ReviewError::AmountInMismatch);
    }
    if !synced(leaves) {
        return Err(ReviewError::UnsyncedFunding);
    }
    active_bin(leaves, confirmation.active_bin)?;
    let lamports = fee(leaves, &confirmation)?;
    let mut result = verify(
        act,
        &hex::encode(wire),
        &read[field],
        confirmation.bound,
        simulate,
    )
    .map_err(ReviewError::Simulation)?;
    result["feeLamports"] = lamports.to_string().into();
    result[name] = read[field].clone();
    result["digest"] = wire_digest(wire).into();
    Ok(result)
}
