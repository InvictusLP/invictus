//! Offline transaction review. Integer amounts cross the boundary as decimal strings.
use jzon::{JsonValue as V, object};
use num_bigint::BigInt;
type Result<T> = std::result::Result<T, &'static str>;
const BAD: &str = "unreadable";
fn text(v: &V) -> Result<&str> {
    v.as_str().ok_or(BAD)
}
fn list(v: &V) -> Result<&[V]> {
    if let V::Array(a) = v { Ok(a) } else { Err(BAD) }
}
fn amount(v: &V) -> Result<BigInt> {
    let s = text(v)?;
    if s.len() > 100 {
        return Err(BAD);
    }
    let n: BigInt = s.parse().map_err(|_| BAD)?;
    if n.to_string() != s {
        return Err(BAD);
    }
    Ok(n)
}
fn natural(v: &V) -> Result<BigInt> {
    let n = amount(v)?;
    if n < 0.into() {
        return Err(BAD);
    }
    Ok(n)
}
const BILLION: i64 = 1_000_000_000;
pub fn fee_of(amount: &BigInt, rate: i64) -> Result<(BigInt, BigInt)> {
    if amount < &0.into() {
        return Err("An amount to charge a fee on is not negative");
    }
    if !(0..=BILLION).contains(&rate) {
        return Err("A fee rate is between 0 and 1,000,000,000 parts per billion");
    }
    let fee = amount * rate / BILLION;
    let net = amount - &fee;
    Ok((fee, net))
}
pub enum Override {
    Exempt,
    Custom(i64),
}
pub fn charge_rate(policy: Option<Override>, schedule: i64) -> i64 {
    match policy {
        None => schedule,
        Some(Override::Exempt) => 0,
        Some(Override::Custom(r)) => r,
    }
}
pub mod cash;
pub mod evm;
pub mod simulate;
fn address(s: &str) -> bool {
    s.len() == 42
        && s.starts_with("0x")
        && s[2..]
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
#[cfg(test)]
mod replay;
pub mod solana;
