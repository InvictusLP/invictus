use super::{
    apply::Reads,
    depth::{Arrays, Seed, program_address},
    *,
};
use crate::{
    evm::{Endpoint, Failure::Invalid},
    rpc::Rpc,
    swaps::Instruction,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::{Variant, solana::from_base58};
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
impl Reads for Rpc {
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
fn transactions(v: &Value, pool: &Pool, row: &Signature) -> Option<TxRead> {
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
    if keys.iter().any(|s| !s.as_str().is_some_and(key)) {
        return None;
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
        && match pool.variant {
            Variant::Dlmm | Variant::Damm => inner.is_none(),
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
        let params=rows.iter().map(|r|json!([r.id,{"commitment":"finalized","encoding":"json","maxSupportedTransactionVersion":1}])).collect::<Vec<_>>();
        self.batch("getTransaction", &params, |i, v| {
            transactions(v, pool, rows[i]).ok_or(Invalid)
        })
        .map(VecDeque::from)
        .map_err(|_| "transaction read failed".into())
    }
    fn block(&mut self, slot: u64) -> Result<Option<BlockInfo>, String> {
        if slot >= 1 << 53 {
            return Err("invalid slot".into());
        }
        self.checked("getBlock",&json!([slot,{"commitment":"finalized","transactionDetails":"none","rewards":false,"maxSupportedTransactionVersion":1}]),|v|{
            if v.is_null(){return Ok(None)}
            let hash=v["blockhash"].as_str().filter(|s|key(s)).and_then(from_base58).and_then(|b|b.try_into().ok()).ok_or(Invalid)?;
            Ok(Some((hash,time(v).ok_or(Invalid)?)))
        }).map_err(|_|"block read failed".into())
    }
}

#[cfg(test)]
#[test]
fn resolve_loaded_programs_before_extracting_recorded_swaps() {
    use invictus_carbon_events::solana::base58;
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
        let (resolved, time) = transactions(&input, &pool, &row).unwrap().unwrap();
        assert!(time.is_none());
        assert_eq!(
            serde_json::to_value(extract(&pool, &resolved).unwrap()).unwrap(),
            case["normal"]["swaps"]
        );
        input["slot"] = json!(row.slot + 1);
        assert!(transactions(&input, &pool, &row).is_none());
        input["slot"] = json!(row.slot);
        input["transaction"]["signatures"][0] = json!("1".repeat(64));
        assert!(transactions(&input, &pool, &row).is_none());
    }
}
