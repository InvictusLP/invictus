//! Exact fractions of the figures an answer derives: read from decimal text, written toward zero. No binary float.
use invictus_carbon_events::{Int, Ratio};

use super::{
    ReadError,
    measurement::{Measured, decimal, is_decimal, unavailable},
};

const MAX_TEXT: usize = 1024;

fn ten(power: usize) -> Result<Int, ReadError> {
    let power = u32::try_from(power).map_err(|_| ReadError::InvalidOutput)?;
    Ok(Int::from(10).pow(power))
}

/// Integer text as the store writes it.
pub(super) fn integer(text: &str) -> Result<Int, ReadError> {
    text.parse().map_err(|_| ReadError::InvalidOutput)
}

/// A token amount in base units: a nonnegative integer of at most 256 bits.
pub(super) fn units(text: &str) -> Result<Int, ReadError> {
    let value = integer(text)?;
    if value < Int::ZERO || value.bits() > 256 || value.to_string() != text {
        return Err(ReadError::InvalidOutput);
    }
    Ok(value)
}

pub(super) fn read(text: &str) -> Result<Ratio, ReadError> {
    if text.len() > MAX_TEXT || !is_decimal(text) {
        return Err(ReadError::InvalidOutput);
    }
    let places = text.split_once('.').map_or(0, |(_, places)| places.len());
    Ok(Ratio {
        numerator: integer(&text.replacen('.', "", 1))?,
        denominator: ten(places)?,
    })
}

/// Decimal text with exactly `places` places, the rest cut off.
pub(super) fn write(ratio: &Ratio, places: usize) -> Result<String, ReadError> {
    let scaled = &ratio.numerator * ten(places)? / &ratio.denominator;
    let sign = if scaled < Int::ZERO { "-" } else { "" };
    let digits = format!("{:0>width$}", scaled.magnitude(), width = places + 1);
    let (whole, fraction) = digits.split_at(digits.len() - places);
    let point = if places == 0 { "" } else { "." };
    decimal(&format!("{sign}{whole}{point}{fraction}"))
}

/// `write`, without the zeros its places end in.
pub(super) fn trimmed(ratio: &Ratio, places: usize) -> Result<String, ReadError> {
    let text = write(ratio, places)?;
    Ok(if places == 0 {
        text
    } else {
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    })
}

pub(super) fn is_zero(ratio: &Ratio) -> bool {
    ratio.numerator == Int::ZERO
}

pub(super) fn add(left: &Ratio, right: &Ratio) -> Ratio {
    // The denominators of stored figures are powers of ten: a sum of many keeps the largest, not their product.
    let (small, large) = if left.denominator < right.denominator {
        (left, right)
    } else {
        (right, left)
    };
    if &large.denominator % &small.denominator == Int::ZERO {
        let scale = &large.denominator / &small.denominator;
        return Ratio {
            numerator: &large.numerator + &small.numerator * scale,
            denominator: large.denominator.clone(),
        };
    }
    Ratio {
        numerator: &left.numerator * &right.denominator + &right.numerator * &left.denominator,
        denominator: &left.denominator * &right.denominator,
    }
}

pub(super) fn multiply(left: &Ratio, right: &Ratio) -> Ratio {
    Ratio {
        numerator: &left.numerator * &right.numerator,
        denominator: &left.denominator * &right.denominator,
    }
}

/// `1 / ratio`, for a ratio above zero.
pub(super) fn inverse(ratio: &Ratio) -> Result<Ratio, ReadError> {
    if ratio.numerator <= Int::ZERO {
        return Err(ReadError::InvalidOutput);
    }
    Ok(Ratio {
        numerator: ratio.denominator.clone(),
        denominator: ratio.numerator.clone(),
    })
}

/// `atoms / 10^decimals`: a token amount in whole tokens.
pub(super) fn tokens(atoms: &Int, decimals: u8) -> Result<Ratio, ReadError> {
    Ok(Ratio {
        numerator: atoms.clone(),
        denominator: ten(decimals.into())?,
    })
}

/// The US dollar worth of an amount in whole tokens, as old as the older of the amount and the price.
pub(super) fn worth(
    amount: &Ratio,
    at: u64,
    price: &Measured<Ratio>,
    places: usize,
) -> Result<Measured<String>, ReadError> {
    let worth = |price| write(&multiply(amount, price), places);
    Ok(match price {
        Measured::Exact { value, observed_at } => Measured::Exact {
            value: worth(value)?,
            observed_at: at.min(*observed_at),
        },
        Measured::Stale { value, observed_at } => Measured::Stale {
            value: worth(value)?,
            observed_at: at.min(*observed_at),
        },
        Measured::Unavailable { reason } => unavailable(reason)?,
    })
}

/// `amount` in percent of `of`.
pub(super) fn percent(amount: Int, of: Int) -> Result<Ratio, ReadError> {
    if of <= Int::ZERO {
        return Err(ReadError::InvalidOutput);
    }
    Ok(Ratio {
        numerator: amount * 100_u32,
        denominator: of,
    })
}

pub(super) fn less(left: &Ratio, right: &Ratio) -> bool {
    &left.numerator * &right.denominator < &right.numerator * &left.denominator
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_read_exactly_and_written_toward_zero() {
        for (text, places, written) in [
            ("1.239", 2, "1.23"),
            ("-1.239", 2, "-1.23"),
            ("-0.001", 2, "0.00"),
            ("0.5", 0, "0"),
            ("12", 3, "12.000"),
        ] {
            assert_eq!(write(&read(text).unwrap(), places).unwrap(), written);
        }
        for (text, places, trimmed) in [
            ("100.500", 3, "100.5"),
            ("100", 2, "100"),
            ("100", 0, "100"),
        ] {
            assert_eq!(
                super::trimmed(&read(text).unwrap(), places).unwrap(),
                trimmed
            );
        }
        for bad in ["", "1.", ".5", "1e3", "+1", "1.2.3", " 1"] {
            assert!(read(bad).is_err(), "{bad}");
        }
        assert!(units("007").is_err() && units("-1").is_err() && units("0").is_ok());
        assert!(units(&"9".repeat(78)).is_err());
    }

    #[test]
    fn a_third_keeps_its_value_until_it_is_written() {
        let third = inverse(&read("3").unwrap()).unwrap();
        let whole = add(&add(&third, &third), &third);
        assert_eq!(write(&whole, 6).unwrap(), "1.000000");
        let sum = add(&read("0.25").unwrap(), &read("-1.125").unwrap());
        assert_eq!(
            (sum.numerator, sum.denominator),
            (Int::from(-875), Int::from(1000))
        );
        assert!(less(&third, &whole) && !less(&whole, &whole));
        assert!(inverse(&read("0").unwrap()).is_err());
    }
}
