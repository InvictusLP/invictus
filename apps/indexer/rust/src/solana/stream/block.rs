use super::super::{discovery::Observed, reads::transactions};
use super::*;
use crate::evm::{Endpoint, Failure::Invalid};
use invictus_protocols::solana::from_base58;
use serde_json::{Value, json};

fn hash(key: &str) -> Option<[u8; 32]> {
    if key.len() > 44 {
        return None;
    }
    from_base58(key)?.try_into().ok()
}

pub(super) struct Block {
    pub slot: u64,
    pub parent: u64,
    pub hash: [u8; 32],
    pub previous: [u8; 32],
    pub time: u64,
    pub accounts: BTreeMap<String, (u64, Account)>,
    pub groups: BTreeMap<String, Vec<Observed>>,
    pub order: BTreeMap<String, i32>,
}

impl Block {
    pub fn new(slot: u64, parent: u64, id: &str, previous: &str, time: u64) -> Option<Self> {
        if slot <= parent || slot >= 1 << 53 || time.checked_mul(1000)? > i64::MAX as u64 {
            return None;
        }
        Some(Self {
            slot,
            parent,
            hash: hash(id)?,
            previous: hash(previous)?,
            time,
            accounts: BTreeMap::new(),
            groups: BTreeMap::new(),
            order: BTreeMap::new(),
        })
    }
    pub fn push(&mut self, mut v: Value, programs: &Programs, index: i32) -> Option<()> {
        if !v.get("meta")?.get("err")?.is_null() {
            return Some(());
        }
        let mut included = BTreeSet::new();
        for keys in [
            &v["transaction"]["message"]["accountKeys"],
            &v["meta"]["loadedAddresses"]["writable"],
            &v["meta"]["loadedAddresses"]["readonly"],
        ] {
            if keys.is_null() {
                continue;
            }
            for key in keys.as_array()? {
                if let Some((p, _)) = programs.get_key_value(key.as_str()?) {
                    included.insert(p);
                }
            }
        }
        if included.is_empty() {
            return Some(());
        }
        let id = v["transaction"]["signatures"][0].as_str()?.to_owned();
        if self.order.insert(id.clone(), index).is_some() {
            return None;
        }
        let sig = Signature {
            id,
            slot: self.slot,
            failed: false,
        };
        v["slot"] = json!(self.slot);
        v["blockTime"] = json!(self.time);
        for program in included {
            let mut pools = BTreeMap::new();
            let (tx, time) = transactions(&v, programs[program].0, &sig, Some(&mut pools))??;
            if !pools.is_empty() {
                self.groups
                    .entry(program.clone())
                    .or_default()
                    .push(Observed { tx, time, pools });
            }
        }
        Some(())
    }
    pub fn finalized(rpc: &mut Rpc, slot: u64, programs: &Programs) -> Result<Self, Error> {
        let params = json!([slot,{"commitment":"finalized","transactionDetails":"full",
            "encoding":"json","rewards":false,"maxSupportedTransactionVersion":1}]);
        rpc.checked("getBlock", &params, |v| {
            Self::parse(slot, v, programs).ok_or(Invalid)
        })
        .map_err(|_| "missing finalized block".into())
    }
    pub(super) fn parse(slot: u64, v: &Value, programs: &Programs) -> Option<Self> {
        let mut b = Block::new(
            slot,
            v["parentSlot"].as_u64()?,
            v["blockhash"].as_str()?,
            v["previousBlockhash"].as_str()?,
            v["blockTime"].as_u64()?,
        )?;
        for (i, tx) in v["transactions"].as_array()?.iter().enumerate() {
            b.push(tx.clone(), programs, i.try_into().ok()?)?;
        }
        Some(b)
    }
}

pub(super) fn root(rpc: &mut Rpc) -> Result<u64, Error> {
    rpc.checked("getSlot", &json!([{"commitment":"finalized"}]), |v| {
        v.as_u64().filter(|n| *n < 1 << 53).ok_or(Invalid)
    })
    .map_err(|_| "missing root".into())
}
pub(super) fn produced(rpc: &mut Rpc, start: u64, end: u64) -> Result<Vec<u64>, Error> {
    rpc.checked(
        "getBlocks",
        &json!([start,end,{"commitment":"finalized"}]),
        |v| {
            let mut previous = start - 1;
            v.as_array()
                .ok_or(Invalid)?
                .iter()
                .map(|n| {
                    let n = n
                        .as_u64()
                        .filter(|&slot| slot > previous && slot <= end)
                        .ok_or(Invalid)?;
                    previous = n;
                    Ok(n)
                })
                .collect()
        },
    )
    .map_err(|_| "missing finalized slots".into())
}
