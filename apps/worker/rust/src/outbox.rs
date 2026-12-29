//! Pure classification of retained v1 outbox events. No queue or effect I/O.
use serde::{Deserialize, Deserializer, de};
use sha2::{Digest, Sha256};

pub const MAX_BYTES: usize = 16_384;
const JS_MAX_SAFE: f64 = 9_007_199_254_740_991.0;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    Oversize,
    Invalid,
    TopicMismatch,
}
impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::Oversize => "payload_too_large",
            Self::Invalid => "invalid_event",
            Self::TopicMismatch => "topic_mismatch",
        }
    }
}

struct V1;
impl<'de> Deserialize<'de> for V1 {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        if f64::deserialize(d)? == 1.0 {
            Ok(V1)
        } else {
            Err(de::Error::custom("unsupported event version"))
        }
    }
}

struct WholeCount;
impl<'de> Deserialize<'de> for WholeCount {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let n = f64::deserialize(d)?;
        if (0.0..=JS_MAX_SAFE).contains(&n) && n.fract() == 0.0 {
            Ok(WholeCount)
        } else {
            Err(de::Error::custom("invalid safe whole count"))
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Block {
    #[serde(rename = "number")]
    _number: WholeCount,
    #[serde(default, deserialize_with = "present_hash")]
    hash: Option<String>,
}
fn present_hash<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}
impl Block {
    fn valid(&self) -> bool {
        self.hash.as_deref().is_none_or(|s| bounded(s, 128))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Pool {
    chain: String,
    protocol: String,
    variant: String,
    deployment: String,
    pool_key: PoolKey,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PoolKey {
    kind: KeyKind,
    value: String,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum KeyKind {
    Address,
    Id,
    Account,
}
impl KeyKind {
    fn wire(self) -> &'static str {
        match self {
            Self::Address => "address",
            Self::Id => "id",
            Self::Account => "account",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Event {
    #[serde(rename = "pool.discovered")]
    Pool {
        #[serde(rename = "v")]
        _version: V1,
        chain: String,
        pool: Pool,
        block: Block,
        tokens: [String; 2],
    },
    #[serde(rename = "token.discovered")]
    Token {
        #[serde(rename = "v")]
        _version: V1,
        chain: String,
        token: String,
        block: Block,
    },
    #[serde(rename = "wallet.added")]
    Wallet {
        #[serde(rename = "v")]
        _version: V1,
        wallet: String,
    },
}

fn bounded(s: &str, max: usize) -> bool {
    // Zod 4.6.7 bounds Unicode code points, verified by the pinned TS oracle.
    (1..=max).contains(&s.chars().count())
}
pub(crate) fn caip2(s: &str) -> Option<(&str, &str)> {
    let (n, r) = s.split_once(':')?;
    ((3..=8).contains(&n.len())
        && (1..=32).contains(&r.len())
        && n.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && r.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some((n, r))
}
fn label(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.len())
        && s.bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
}
fn base58(s: &str) -> bool {
    s.bytes()
        .all(|b| b.is_ascii_alphanumeric() && !b"0OIl".contains(&b))
}
fn hex_bytes(s: &str, length: usize) -> Option<&str> {
    s.strip_prefix("0x")
        .filter(|x| x.len() == length && x.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[cfg(feature = "postgres-intake")]
pub(crate) fn pool_key(input: &serde_json::Value) -> Option<String> {
    let pool: Pool = serde_json::from_value(input.clone()).ok()?;
    pool.valid().then(|| {
        [
            pool.chain,
            pool.protocol,
            pool.variant,
            pool.deployment,
            pool.pool_key.kind.wire().into(),
            pool.pool_key.value,
        ]
        .join(":")
    })
}

impl Pool {
    fn valid(&self) -> bool {
        if !label(&self.protocol, 32) || !label(&self.variant, 32) || !label(&self.deployment, 64) {
            return false;
        }
        let Some((ns, chain)) = caip2(&self.chain) else {
            return false;
        };
        let key = &self.pool_key.value;
        match (ns, self.pool_key.kind) {
            ("eip155", kind)
                if chain.bytes().all(|b| b.is_ascii_digit())
                    && (chain == "0" || !chain.starts_with('0')) =>
            {
                match kind {
                    KeyKind::Address => {
                        hex_bytes(key, 40).is_some_and(|x| x.bytes().any(|b| b != b'0'))
                    }
                    KeyKind::Id => hex_bytes(key, 64).is_some(),
                    KeyKind::Account => false,
                }
            }
            ("solana", KeyKind::Account) => {
                chain.len() == 32 && base58(chain) && (32..=44).contains(&key.len()) && base58(key)
            }
            _ => false,
        }
    }
}

/// The recognized wire event and natural key, not handler readiness.
#[derive(Debug, Eq, PartialEq)]
pub enum Admitted {
    Token(String),
    PoolNoop(String),
    Wallet(String),
}

fn sha_key(value: serde_json::Value) -> String {
    use std::fmt::Write;
    let mut key = String::with_capacity(64);
    for byte in Sha256::digest(value.to_string().as_bytes()) {
        write!(&mut key, "{byte:02x}").expect("writing to String does not fail");
    }
    key
}

/// Pass `None` when storage withheld an over-budget payload.
pub fn admit(topic: &str, payload: Option<&str>) -> Result<Admitted, Refusal> {
    let raw = payload
        .filter(|s| s.len() <= MAX_BYTES)
        .ok_or(Refusal::Oversize)?;
    let e: Event = serde_json::from_str(raw).map_err(|_| Refusal::Invalid)?;
    let (actual, admitted) = match e {
        Event::Pool {
            chain,
            pool,
            block,
            tokens,
            ..
        } if chain == pool.chain
            && pool.valid()
            && block.valid()
            && tokens.iter().all(|s| bounded(s, 64)) =>
        {
            // createPoolIdentity validates only; retain the original registry key case.
            (
                "pool.discovered",
                Admitted::PoolNoop(sha_key(serde_json::json!([
                    "pool.discovered",
                    1,
                    pool.chain,
                    pool.protocol,
                    pool.variant,
                    pool.deployment,
                    pool.pool_key.kind.wire(),
                    pool.pool_key.value
                ]))),
            )
        }
        Event::Token {
            chain,
            token,
            block,
            ..
        } if caip2(&chain).is_some() && bounded(&token, 64) && block.valid() => (
            "token.discovered",
            Admitted::Token(sha_key(serde_json::json!([
                "token.discovered",
                1,
                chain,
                token
            ]))),
        ),
        Event::Wallet { wallet, .. }
            if wallet.split_once(':').is_some_and(|(family, address)| {
                matches!(family, "evm" | "solana")
                    && (1..=57).contains(&address.len())
                    && address.bytes().all(|b| b.is_ascii_alphanumeric())
            }) =>
        {
            ("wallet.added", Admitted::Wallet(wallet))
        }
        _ => return Err(Refusal::Invalid),
    };
    if topic == actual {
        Ok(admitted)
    } else {
        Err(Refusal::TopicMismatch)
    }
}
