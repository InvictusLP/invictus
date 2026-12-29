//! The parts of a stored JSON document, held to the contract as it is read: one that breaks it is never sent. A field
//! the contract does not name is left out, as zod does.
use std::{borrow::Cow, collections::BTreeMap};

use serde::{Deserialize, Deserializer, Serialize, de::Error};

use super::{
    CHAINS,
    measurement::{is_decimal, nonnegative_integer},
    ratio,
};

/// Text of `MIN` to `MAX` characters, counted as JavaScript does.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct Text<const MIN: usize, const MAX: usize>(pub(super) String);

impl<const MIN: usize, const MAX: usize> TryFrom<String> for Text<MIN, MAX> {
    type Error = &'static str;
    fn try_from(text: String) -> Result<Self, Self::Error> {
        let held = (MIN..=MAX).contains(&text.encode_utf16().count());
        held.then_some(Self(text)).ok_or("text out of bounds")
    }
}

macro_rules! text {
    ($($(#[$doc:meta])* $name:ident: $test:expr;)*) => {$(
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(try_from = "String")]
        pub(super) struct $name(pub(super) String);

        impl TryFrom<String> for $name {
            type Error = &'static str;
            fn try_from(text: String) -> Result<Self, Self::Error> {
                let test: fn(&str) -> bool = $test;
                test(&text).then_some(Self(text)).ok_or(stringify!($name))
            }
        }
    )*};
}

text! {
    /// Exact decimal text.
    Decimal: |text| text.len() <= 80 && is_decimal(text);
    /// A token amount in base units.
    Units: |text| ratio::units(text).is_ok();
    /// `auto`, or a percent.
    Slippage: |text| text == "auto" || (text.len() <= 80 && is_decimal(text));
    /// A SHA-256 digest, also what names a logo.
    Digest: |text| text.len() == 64 && is_lower_hex(text);
    /// An id the API made.
    PublicId: is_public_id;
    /// ISO 4217.
    Currency: |text| text.len() == 3 && text.bytes().all(|b| b.is_ascii_uppercase());
    /// `HH:MM`.
    Clock: |text| matches!(text.as_bytes(), [a, b, b':', c, d]
        if matches!((a, b), (b'0' | b'1', b'0'..=b'9') | (b'2', b'0'..=b'3'))
            && (b'0'..=b'5').contains(c) && d.is_ascii_digit());
    EvmAddress: |text| super::address::evm(text, &[20]).is_some();
    CallData: |text| text.len() <= 262_144 && text.strip_prefix("0x").is_some_and(is_lower_hex);
    /// A Solana message in padded base64.
    Message: |text| {
        let body = text.trim_end_matches('=');
        (1..=4096).contains(&text.len()) && text.len().is_multiple_of(4) && text.len() - body.len() <= 2
            && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    };
}

fn is_lower_hex(text: &str) -> bool {
    text.bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn is_public_id(text: &str) -> bool {
    (8..=64).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A chain by its slug.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(super) struct Chain(&'static str);

impl<'de> Deserialize<'de> for Chain {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let text = Cow::<str>::deserialize(from)?;
        let known = CHAINS.iter().find(|(slug, _)| *slug == text);
        known
            .map(|(slug, _)| Self(slug))
            .ok_or_else(|| D::Error::custom("not a chain"))
    }
}

/// Unix seconds, or another whole number JavaScript holds exactly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "i64")]
pub(super) struct Whole(pub(super) u64);

impl TryFrom<i64> for Whole {
    type Error = &'static str;
    fn try_from(number: i64) -> Result<Self, Self::Error> {
        nonnegative_integer(number)
            .map(Self)
            .map_err(|_| "not a whole number")
    }
}

/// A list of `MIN` to `MAX` items.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<T>")]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
pub(super) struct List<T, const MIN: usize, const MAX: usize>(pub(super) Vec<T>);

impl<T, const MIN: usize, const MAX: usize> TryFrom<Vec<T>> for List<T, MIN, MAX> {
    type Error = &'static str;
    fn try_from(items: Vec<T>) -> Result<Self, Self::Error> {
        let held = (MIN..=MAX).contains(&items.len());
        held.then_some(Self(items)).ok_or("list out of bounds")
    }
}

/// An object of at most `MAX` entries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "BTreeMap<K, V>")]
#[serde(bound(deserialize = "K: Deserialize<'de> + Ord, V: Deserialize<'de>"))]
pub(super) struct Map<K, V, const MAX: usize>(BTreeMap<K, V>);

impl<K, V, const MAX: usize> TryFrom<BTreeMap<K, V>> for Map<K, V, MAX> {
    type Error = &'static str;
    fn try_from(entries: BTreeMap<K, V>) -> Result<Self, Self::Error> {
        let held = entries.len() <= MAX;
        held.then_some(Self(entries)).ok_or("too many entries")
    }
}

/// A field that must be there and may be null. Without this serde reads an absent one as null.
pub(super) fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    from: D,
) -> Result<Option<T>, D::Error> {
    Option::deserialize(from)
}

/// A field that may be absent and is never null.
pub(super) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    from: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(from).map(Some)
}

type Source = Text<1, 40>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Side {
    value: Decimal,
    source: Source,
}

/// A stored figure with its state, in every state the contract has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "status",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Figure {
    Exact {
        value: Decimal,
        observed_at: Whole,
    },
    Stale {
        value: Decimal,
        observed_at: Whole,
    },
    Provisional {
        value: Decimal,
        observed_at: Whole,
        source: Source,
    },
    Disputed {
        #[serde(deserialize_with = "two_sources")]
        values: [Side; 2],
        observed_at: Whole,
    },
    Unavailable {
        reason: Text<1, 200>,
    },
}

fn two_sources<'de, D: Deserializer<'de>>(from: D) -> Result<[Side; 2], D::Error> {
    let sides = <[Side; 2]>::deserialize(from)?;
    if sides[0].source == sides[1].source {
        return Err(D::Error::custom("a dispute is between two sources"));
    }
    Ok(sides)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Token {
    chain: Chain,
    #[serde(deserialize_with = "nullable")]
    address: Option<Text<1, 64>>,
    symbol: Text<1, 64>,
    name: Text<1, 128>,
    #[serde(deserialize_with = "nullable")]
    logo: Option<Digest>,
    #[serde(deserialize_with = "decimals")]
    decimals: u8,
}

fn decimals<'de, D: Deserializer<'de>>(from: D) -> Result<u8, D::Error> {
    u8::deserialize(from).and_then(|decimals| {
        (decimals <= 36)
            .then_some(decimals)
            .ok_or_else(|| D::Error::custom("too many decimals"))
    })
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    use super::*;

    fn reads<T: DeserializeOwned>(value: Value) -> bool {
        serde_json::from_value::<T>(value).is_ok()
    }

    #[test]
    fn a_text_is_held_to_its_shape() {
        assert!(reads::<Text<1, 2>>(json!("é")) && !reads::<Text<1, 2>>(json!("")));
        assert!(!reads::<Text<1, 1>>(json!("😀")), "two UTF-16 units");
        for (time, good) in [
            ("00:00", true),
            ("23:59", true),
            ("24:00", false),
            ("12:60", false),
            ("1:00", false),
        ] {
            assert_eq!(reads::<Clock>(json!(time)), good, "{time}");
        }
        for (message, good) in [
            ("AQID", true),
            ("AQI=", true),
            ("AQ==", true),
            ("A===", false),
            ("AQI", false),
            ("AQ-_", false),
            ("", false),
        ] {
            assert_eq!(reads::<Message>(json!(message)), good, "{message}");
        }
        assert!(reads::<CallData>(json!("0x")) && !reads::<CallData>(json!("0xAB")));
        assert!(reads::<Units>(json!("0")) && !reads::<Units>(json!("01")));
        assert!(!reads::<Units>(json!(1)), "an amount is never a number");
        assert!(reads::<Chain>(json!("base")) && !reads::<Chain>(json!("eip155:8453")));
        assert!(!reads::<Whole>(json!(-1)) && !reads::<Whole>(json!(1_u64 << 53)));
    }

    #[test]
    fn a_figure_is_closed_and_a_dispute_has_two_sources() {
        let exact = json!({"status": "exact", "value": "1.5", "observedAt": 5});
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<Figure>(exact.clone()).unwrap()).unwrap(),
            exact
        );
        assert!(!reads::<Figure>(
            json!({"status": "exact", "value": "1.5", "observedAt": 5, "source": "x"})
        ));
        assert!(!reads::<Figure>(json!({"status": "unavailable"})));
        let dispute = |b: &str| {
            json!({"status": "disputed", "observedAt": 5, "values": [
                {"value": "1", "source": "a"}, {"value": "2", "source": b}]})
        };
        assert!(reads::<Figure>(dispute("b")) && !reads::<Figure>(dispute("a")));
    }

    #[test]
    fn an_absent_field_is_not_a_null_one() {
        let mut token = json!({"chain": "base", "address": null, "symbol": "A", "name": "A", "logo": null, "decimals": 18});
        assert!(reads::<Token>(token.clone()));
        token["decimals"] = 37.into();
        assert!(!reads::<Token>(token.clone()));
        token["decimals"] = 6.into();
        token.as_object_mut().unwrap().remove("address");
        assert!(!reads::<Token>(token));
    }
}
