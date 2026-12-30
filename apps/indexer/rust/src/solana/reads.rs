use super::{
    apply::Reads,
    depth::{Arrays, Seed, program_address},
    discovery::Observed,
    instructions::{Call, call},
    *,
};
use crate::{
    evm::{Endpoint, Failure::Invalid},
    rpc::Rpc,
    swaps::Instruction,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_protocols::{Variant, solana::from_base58};
use serde_json::{Value, json};

fn safe(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n < 1 << 53)
}
fn time(v: &Value) -> Option<Option<u64>> {
    match v.get("blockTime")? {
        Value::Null => Some(None),
        t => Some(Some(safe(t)?)),
    }
}
fn key(s: &str) -> bool {
    (32..=44).contains(&s.len()) && s.parse::<solana_pubkey::Pubkey>().is_ok()
}
fn signature(s: &str) -> bool {
    (64..=90).contains(&s.len()) && from_base58(s).is_some_and(|b| b.len() == 64)
}
fn accounts(v: &Value, len: usize, min: Option<u64>) -> Option<Accounts> {
    let slot = safe(&v["context"]["slot"])?;
    let rows = v["value"].as_array()?;
    if rows.len() != len || min.is_some_and(|n| slot < n) {
        return None;
    }
    let mut accounts = Vec::with_capacity(len);
    for row in rows {
        if row.is_null() {
            accounts.push(None);
            continue;
        }
        let owner = row["owner"].as_str()?;
        let bytes = row["data"].as_array()?;
        if !key(owner) || bytes.len() != 2 || bytes[1] != "base64" {
            return None;
        }
        let raw = bytes[0].as_str()?;
        if raw.len() > (10 * 1024 * 1024 * 4usize).div_ceil(3) + 4 {
            return None;
        }
        let data = STANDARD.decode(raw).ok()?;
        if data.len() > 10 << 20 {
            return None;
        }
        accounts.push(Some(Account {
            owner: owner.into(),
            lamports: safe(&row["lamports"])?,
            data,
        }));
    }
    Some(Accounts { slot, accounts })
}
fn params(row: &Signature) -> Value {
    json!([row.id,{"commitment":"finalized","encoding":"json","maxSupportedTransactionVersion":1}])
}
impl Reads for Rpc {
    fn observe(&mut self, variant: Variant, rows: &[&Signature]) -> Result<Vec<Observed>, String> {
        let requests = rows.iter().map(|r| params(r)).collect::<Vec<_>>();
        self.batch("getTransaction", &requests, |i, v| {
            let mut pools = BTreeMap::new();
            let (tx, time) = transactions(v, variant, rows[i], Some(&mut pools))
                .flatten()
                .ok_or(Invalid)?;
            Ok(Observed { tx, time, pools })
        })
        .map_err(|_| "program transaction unavailable".into())
    }

    fn confirmed(&mut self, keys: &[String], min: Option<u64>) -> Result<Accounts, String> {
        if !(1..=100).contains(&keys.len())
            || keys.iter().any(|s| !key(s))
            || min.is_some_and(|s| s >= 1 << 53)
        {
            return Err("invalid account request".into());
        }
        let mut options = json!({"commitment":"confirmed","encoding":"base64"});
        if let Some(slot) = min {
            options["minContextSlot"] = json!(slot)
        }
        self.checked("getMultipleAccounts", &json!([keys, options]), |v| {
            accounts(v, keys.len(), min).ok_or(Invalid)
        })
        .map_err(|_| "account read failed".into())
    }
}
impl Arrays for Rpc {
    fn read(
        &mut self,
        program: &str,
        seeds: &[Seed],
    ) -> Result<Vec<Option<Account>>, &'static str> {
        let keys = seeds
            .iter()
            .map(|s| program_address(program, s).map(|x| x.0))
            .collect::<Result<Vec<_>, _>>()?;
        self.confirmed(&keys, None)
            .map(|a| a.accounts)
            .map_err(|_| "depth account read failed")
    }
}
pub(super) fn transactions(
    v: &Value,
    variant: Variant,
    row: &Signature,
    pools: Option<&mut BTreeMap<String, bool>>,
) -> Option<TxRead> {
    if v.is_null() {
        return Some(None);
    }
    let tx = v.get("transaction")?;
    let signatures = tx["signatures"].as_array()?;
    let meta = v.get("meta")?;
    let failed = !meta.get("err")?.is_null();
    if safe(&v["slot"])? != row.slot
        || failed != row.failed
        || signatures.first()?.as_str()? != row.id
        || signatures
            .iter()
            .any(|s| !s.as_str().is_some_and(signature))
    {
        return None;
    }
    let logs = match &meta["logMessages"] {
        Value::Null => None,
        lines => Some(
            lines
                .as_array()?
                .iter()
                .map(|s| s.as_str().filter(|s| s.len() <= 10000).map(str::to_owned))
                .collect::<Option<Vec<_>>>()?,
        ),
    };
    let mut keys = tx["message"]["accountKeys"]
        .as_array()?
        .iter()
        .collect::<Vec<_>>();
    if let Some(loaded) = meta.get("loadedAddresses") {
        for list in ["writable", "readonly"] {
            keys.extend(loaded[list].as_array()?);
        }
    }
    if keys.len() > 256 || keys.iter().any(|s| !s.as_str().is_some_and(key)) {
        return None;
    }
    let discovering = pools.is_some();
    if let Some(found) = pools {
        let owner = variant.program().to_string();
        let mut inspect = |ix: &Value| -> Option<()> {
            let key_at = |i: &Value| {
                keys.get(usize::from(u8::try_from(i.as_u64()?).ok()?))?
                    .as_str()
            };
            if key_at(&ix["programIdIndex"])? != owner {
                return Some(());
            }
            let data = ix["data"].as_str().filter(|s| s.len() <= 1 << 16)?;
            match call(variant, &from_base58(data)?) {
                Some(Call::Pool(index, swap)) => {
                    let key = key_at(ix["accounts"].get(index)?)?;
                    *found.entry(key.to_owned()).or_default() |= swap;
                }
                Some(Call::Router) => {
                    for data in crate::swaps::logged(logs.as_ref()?, &owner).ok()? {
                        let invictus_protocols::SwapEvent::Clmm(event) =
                            invictus_protocols::decode(variant, variant.program(), &data).ok()?
                        else {
                            return None;
                        };
                        found.insert(event.pool_state.to_string(), true);
                    }
                }
                None => (),
            }
            Some(())
        };
        for ix in tx["message"]["instructions"].as_array()? {
            inspect(ix)?;
        }
        for group in meta["innerInstructions"].as_array()? {
            for ix in group["instructions"].as_array()? {
                inspect(ix)?;
            }
        }
    }
    let inner = match &meta["innerInstructions"] {
        Value::Null => None,
        groups => {
            let mut inner = Vec::new();
            for g in groups.as_array()? {
                for instruction in g["instructions"].as_array()? {
                    let index = usize::try_from(instruction["programIdIndex"].as_u64()?).ok()?;
                    let program = keys.get(index)?.as_str()?.to_owned();
                    let raw = instruction["data"].as_str()?;
                    if raw.len() > 1 << 16 {
                        return None;
                    }
                    inner.push(Instruction {
                        program,
                        data: STANDARD.encode(from_base58(raw)?),
                    });
                }
            }
            Some(inner)
        }
    };
    if !failed
        && !discovering
        && match variant {
            Variant::Dlmm | Variant::Damm | Variant::PumpSwap => inner.is_none(),
            _ => logs
                .as_ref()
                .is_none_or(|l| l.iter().any(|s| s == "Log truncated")),
        }
    {
        return None;
    }
    Some(Some((
        Transaction {
            signature: row.id.clone(),
            slot: row.slot,
            failed,
            logs,
            inner,
        },
        time(v)?,
    )))
}
impl Finalized for Rpc {
    fn signatures(
        &mut self,
        pool: &str,
        before: Option<&str>,
        limit: usize,
        min_slot: Option<u64>,
    ) -> Result<Vec<Signature>, String> {
        if !key(pool)
            || before.is_some_and(|s| !signature(s))
            || !(1..=1000).contains(&limit)
            || min_slot.is_some_and(|n| n >= 1 << 53)
        {
            return Err("invalid signature request".into());
        }
        let mut options = json!({"commitment":"finalized","limit":limit});
        if let Some(s) = before {
            options["before"] = json!(s)
        }
        if let Some(n) = min_slot {
            options["minContextSlot"] = json!(n)
        }
        self.checked("getSignaturesForAddress", &json!([pool, options]), |v| {
            let rows = v.as_array().ok_or(Invalid)?;
            if rows.len() > limit {
                return Err(Invalid);
            }
            let mut seen = BTreeSet::new();
            let mut previous = u64::MAX;
            rows.iter()
                .map(|r| {
                    let id = r["signature"].as_str().ok_or(Invalid)?;
                    let slot = safe(&r["slot"]).ok_or(Invalid)?;
                    if !signature(id) || slot > previous || !seen.insert(id) || time(r).is_none() {
                        return Err(Invalid);
                    }
                    previous = slot;
                    Ok(Signature {
                        id: id.into(),
                        slot,
                        failed: !r.get("err").ok_or(Invalid)?.is_null(),
                    })
                })
                .collect()
        })
        .map_err(|_| "signature read failed".into())
    }
    fn transaction(&mut self, pool: &Pool, row: &Signature) -> Result<TxRead, String> {
        self.transactions(pool, &[row])?
            .pop_front()
            .ok_or_else(|| "missing transaction".into())
    }
    fn transactions(
        &mut self,
        pool: &Pool,
        rows: &[&Signature],
    ) -> Result<VecDeque<TxRead>, String> {
        if rows.iter().any(|r| !signature(&r.id)) {
            return Err("invalid transaction request".into());
        }
        let params = rows.iter().map(|r| params(r)).collect::<Vec<_>>();
        self.batch("getTransaction", &params, |i, v| {
            transactions(v, pool.variant, rows[i], None).ok_or(Invalid)
        })
        .map(VecDeque::from)
        .map_err(|_| "transaction read failed".into())
    }
    fn block(&mut self, slot: u64) -> Result<Option<BlockInfo>, String> {
        self.blocks(&[slot])?
            .pop()
            .ok_or_else(|| "missing block result".into())
    }
    fn blocks(&mut self, slots: &[u64]) -> Result<Vec<Option<BlockInfo>>, String> {
        if slots.iter().any(|s| *s >= 1 << 53) {
            return Err("invalid slot".into());
        }
        let requests=slots.iter().map(|slot| json!([slot,{"commitment":"finalized","transactionDetails":"none","rewards":false,"maxSupportedTransactionVersion":1}])).collect::<Vec<_>>();
        self.batch("getBlock", &requests, |_, v| {
            if v.is_null() {
                return Ok(None);
            }
            let hash = v["blockhash"]
                .as_str()
                .filter(|s| key(s))
                .and_then(from_base58)
                .and_then(|b| b.try_into().ok())
                .ok_or(Invalid)?;
            Ok(Some((hash, time(v).ok_or(Invalid)?)))
        })
        .map_err(|_| "block read failed".into())
    }
}

#[cfg(test)]
#[test]
fn resolve_loaded_programs_before_extracting_recorded_swaps() {
    use invictus_protocols::solana::base58;
    let recorded: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../tests/fixtures/swaps.json")).unwrap();
    assert_eq!(recorded.len(), cases.len());
    for (tx, case) in recorded.into_iter().zip(cases) {
        let pool: Pool = serde_json::from_value(case["pool"].clone()).unwrap();
        let row = Signature {
            id: tx.signature.clone(),
            slot: tx.slot,
            failed: tx.failed,
        };
        let instructions = tx.inner.as_ref().unwrap();
        let readonly = instructions
            .iter()
            .map(|ix| &ix.program)
            .collect::<Vec<_>>();
        let encoded=instructions.iter().enumerate().map(|(i,ix)|json!({"programIdIndex":i+1,"data":base58(&STANDARD.decode(&ix.data).unwrap())})).collect::<Vec<_>>();
        let mut input = json!({"slot":tx.slot,"blockTime":null,"transaction":{"signatures":[tx.signature],"message":{"accountKeys":[pool.address]}},
            "meta":{"err":null,"logMessages":tx.logs,"loadedAddresses":{"writable":[],"readonly":readonly},"innerInstructions":[{"instructions":encoded}]}});
        let (resolved, time) = transactions(&input, pool.variant, &row, None)
            .unwrap()
            .unwrap();
        assert!(time.is_none());
        assert_eq!(
            serde_json::to_value(extract(&pool, &resolved).unwrap()).unwrap(),
            case["normal"]["swaps"]
        );
        input["slot"] = json!(row.slot + 1);
        assert!(transactions(&input, pool.variant, &row, None).is_none());
        input["slot"] = json!(row.slot);
        input["transaction"]["signatures"][0] = json!("1".repeat(64));
        assert!(transactions(&input, pool.variant, &row, None).is_none());
    }
}

#[test]
fn discover_outer_and_inner_calls_with_loaded_keys() {
    use invictus_protocols::solana::base58;
    let signature = Signature {
        id: "1".repeat(64),
        slot: 42,
        failed: false,
    };
    let owner = Variant::Damm.program().to_string();
    let created = base58(&[1; 32]);
    let swapped = base58(&[2; 32]);
    let mut raw = json!({
        "slot":42,"blockTime":null,
        "transaction":{"signatures":[signature.id],"message":{
            "accountKeys":[owner],
            "instructions":[{"programIdIndex":0,"accounts":[0,0,0,0,0,0,1],"data":base58(&[95,180,10,172,84,174,232,40])}]
        }},
        "meta":{"err":null,"loadedAddresses":{"writable":[created,swapped],"readonly":[]},
            "innerInstructions":[{"instructions":[{"programIdIndex":0,"accounts":[0,2],"data":base58(&[248,198,158,145,225,117,135,200])}]}]}
    });
    let mut pools = BTreeMap::new();
    assert!(
        transactions(&raw, Variant::Damm, &signature, Some(&mut pools))
            .flatten()
            .is_some()
    );
    assert_eq!(pools, BTreeMap::from([(created, false), (swapped, true)]));
    raw["transaction"]["message"]["instructions"][0]["accounts"][6] = json!(3);
    assert!(transactions(&raw, Variant::Damm, &signature, Some(&mut pools)).is_none());
}
