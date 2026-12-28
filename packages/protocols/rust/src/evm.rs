//! Strict per-contract decoding. The registry uses the same verified files as TypeScript.
use crate::Result;
use alloy_dyn_abi::{DynSolValue as Value, EventExt};
use alloy_json_abi::{Event, JsonAbi};
use alloy_primitives::{B256, hex};
use std::{collections::BTreeMap, sync::OnceLock};

pub struct Contract {
    source: &'static str,
    events: OnceLock<Result<BTreeMap<B256, Event>>>,
}
#[derive(Debug)]
pub struct Log {
    pub name: String,
    pub args: BTreeMap<String, Value>,
}
const BAD: &str = "malformed-data";
// Alloy can retain all 256 bits of a narrow integer when round-tripping.
fn fits(value: &Value) -> bool {
    match value {
        Value::Uint(n, w) => n.bit_len() <= *w,
        Value::Int(n, w) => n.bits() as usize <= *w,
        Value::Tuple(v) | Value::Array(v) => v.iter().all(fits),
        _ => true,
    }
}
impl Contract {
    pub(crate) const fn new(source: &'static str) -> Self {
        Self {
            source,
            events: OnceLock::new(),
        }
    }
    pub fn events(&self) -> Result<&BTreeMap<B256, Event>> {
        self.events
            .get_or_init(|| {
                let abi = JsonAbi::from_json_str(self.source).map_err(|_| "invalid-abi")?;
                Ok(abi
                    .events
                    .into_values()
                    .flatten()
                    .map(|e| (e.selector(), e))
                    .collect())
            })
            .as_ref()
            .map_err(|e| *e)
    }
    /// O(data length), capped at 64 KiB before allocation.
    pub fn decode(&self, topics: &[&str], data: &str) -> Result<Log> {
        let invalid = "invalid-log";
        if !(1..=4).contains(&topics.len()) || data.len() > 131074 || !data.starts_with("0x") {
            return Err(invalid);
        }
        let topics = topics
            .iter()
            .map(|t| {
                if t.len() != 66 || !t.starts_with("0x") {
                    return Err(invalid);
                }
                t.parse::<B256>().map_err(|_| invalid)
            })
            .collect::<Result<Vec<_>>>()?;
        let data = hex::decode(data).map_err(|_| invalid)?;
        let event = self.events()?.get(&topics[0]).ok_or("unknown-event")?;
        let decoded = event
            .decode_log_parts(topics.iter().copied(), &data)
            .map_err(|_| BAD)?;
        let encoded = decoded.encode_log_data();
        if encoded.topics() != topics || encoded.data.as_ref() != data {
            return Err(BAD);
        }
        let mut indexed = decoded.indexed.into_iter();
        let mut body = decoded.body.into_iter();
        let mut args = BTreeMap::new();
        for (i, param) in event.inputs.iter().enumerate() {
            let value = if param.indexed {
                indexed.next()
            } else {
                body.next()
            }
            .ok_or(BAD)?;
            if !fits(&value) {
                return Err(BAD);
            }
            args.insert(
                if param.name.is_empty() {
                    format!("unnamed{i}")
                } else {
                    param.name.clone()
                },
                value,
            );
        }
        Ok(Log {
            name: event.name.clone(),
            args,
        })
    }
}
pub static REGISTRY: &[(&str, &Contract)] = &[
    ("uniswap/v2/factory", &crate::uniswap::v2::FACTORY),
    ("uniswap/v2/pair", &crate::uniswap::v2::PAIR),
    ("uniswap/v3/factory", &crate::uniswap::v3::FACTORY),
    ("uniswap/v3/pool", &crate::uniswap::v3::POOL),
    (
        "uniswap/v3/positionManager",
        &crate::uniswap::v3::POSITION_MANAGER,
    ),
    ("uniswap/v4/poolManager", &crate::uniswap::v4::POOL_MANAGER),
    ("aerodrome/v2/factory", &crate::aerodrome::v2::FACTORY),
    ("aerodrome/v2/pool", &crate::aerodrome::v2::POOL),
    (
        "aerodrome/slipstream/factory",
        &crate::aerodrome::slipstream::FACTORY,
    ),
    (
        "aerodrome/slipstream/pool",
        &crate::aerodrome::slipstream::POOL,
    ),
    ("metric/omm/factory", &crate::metric::omm::FACTORY),
    ("metric/omm/pool", &crate::metric::omm::POOL),
    ("pancake/v3/factory", &crate::pancake::v3::FACTORY),
    ("pancake/v3/pool", &crate::pancake::v3::POOL),
    (
        "pancake/infinity-cl/poolManager",
        &crate::pancake::infinity_cl::POOL_MANAGER,
    ),
    (
        "pancake/infinity-bin/poolManager",
        &crate::pancake::infinity_bin::POOL_MANAGER,
    ),
    ("ramses/v2/pair", &crate::ramses::v2::PAIR),
    ("ramses/v2/factory", &crate::ramses::v2::FACTORY),
    ("ramses/v3/factory", &crate::ramses::v3::FACTORY),
    ("ramses/v3/pool", &crate::ramses::v3::POOL),
    ("ramses/dlmm/factory", &crate::ramses::dlmm::FACTORY),
    ("ramses/dlmm/pair", &crate::ramses::dlmm::PAIR),
];
