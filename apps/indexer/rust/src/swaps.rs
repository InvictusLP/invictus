//! Attribution and exact balance changes for one normalized @invictus/chains transaction.
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_protocols::{SwapEvent, Variant, decode};
use serde::{Deserialize, Serialize};
use solana_pubkey::Pubkey;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Pool {
    pub address: String,
    pub variant: Variant,
    #[serde(rename = "token0")]
    pub token0: String,
    pub fees: Option<Fees>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fees {
    pub(crate) protocol_fee_rate: String,
    pub(crate) fund_fee_rate: String,
}

impl Fees {
    fn rates(&self) -> Option<(u128, u128)> {
        let p = self.protocol_fee_rate.parse::<u64>().ok()?;
        let f = self.fund_fee_rate.parse::<u64>().ok()?;
        (p.checked_add(f)? <= 1_000_000).then_some((p.into(), f.into()))
    }
}
impl Pool {
    pub fn valid(&self) -> bool {
        self.address.parse::<Pubkey>().is_ok()
            && self.token0.parse::<Pubkey>().is_ok()
            && match self.variant {
                Variant::Cpmm => self.fees.as_ref().and_then(Fees::rates).is_some(),
                _ => self.fees.is_none(),
            }
    }
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Transaction {
    pub signature: String,
    pub slot: u64,
    pub failed: bool,
    pub logs: Option<Vec<String>>,
    pub inner: Option<Vec<Instruction>>,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct Instruction {
    pub program: String,
    pub data: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Swap {
    pub(crate) pool: String,
    pub(crate) signature: String,
    pub(crate) slot: u64,
    pub(crate) ordinal: usize,
    pub(crate) amount0: String,
    pub(crate) amount1: String,
    pub(crate) fee_ppb: Option<String>,
    pub(crate) sender: Option<String>,
    pub(crate) sqrt_price: Option<String>,
    pub(crate) tick: Option<i32>,
    pub(crate) liquidity: Option<String>,
    pub(crate) active_bin_id: Option<i32>,
    pub(crate) reserve0: Option<String>,
    pub(crate) reserve1: Option<String>,
}

pub(crate) fn logged(lines: &[String], program: &str) -> Result<Vec<Vec<u8>>, String> {
    use invictus_chains::solana_trace::{TraceError, transaction_data};
    transaction_data(lines, program).map_err(|error| {
        match error {
            TraceError::Truncated if lines.iter().any(|line| line == "Log truncated") => {
                "transaction logs are truncated"
            }
            TraceError::Truncated => "incomplete logs",
            TraceError::BadData(_) => "bad base64",
            TraceError::UnexpectedData(_) => "unattributed event",
            TraceError::Invocation(_) => "invalid invocation",
            _ => "unproven invocation",
        }
        .into()
    })
}

const CPI: [u8; 8] = [228, 69, 165, 46, 81, 203, 154, 29];
const LEGACY_SWAP: [u8; 8] = [81, 108, 227, 190, 205, 208, 10, 196];

fn inner(instructions: &[Instruction], program: &str) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::new();
    for i in instructions.iter().filter(|i| i.program == program) {
        let bytes = STANDARD.decode(&i.data).map_err(|_| "bad base64")?;
        if let Some(data) = bytes.strip_prefix(&CPI) {
            out.push(data.to_vec())
        } else if bytes.len() < 8 {
            return Err("short instruction".into());
        }
    }
    Ok(out)
}

/// O(transaction bytes). Any refusal invalidates this entire signature.
pub fn extract(pool: &Pool, tx: &Transaction) -> Result<Vec<Swap>, String> {
    if tx.failed {
        return Ok(vec![]);
    }
    let program = pool.variant.program();
    let events = match pool.variant {
        Variant::Dlmm | Variant::Damm | Variant::PumpSwap => inner(
            tx.inner
                .as_deref()
                .ok_or("transaction inner instructions are unavailable")?,
            &program.to_string(),
        )?,
        _ => logged(
            tx.logs
                .as_deref()
                .ok_or("transaction logs are unavailable")?,
            &program.to_string(),
        )?,
    };
    let mut swaps = Vec::new();
    let mut legacy = None;
    // A route can visit several venues. Rank the emitting programs in
    // invocation order and reserve disjoint ranges within this signature.
    let venues = [
        Variant::Dlmm,
        Variant::Damm,
        Variant::Clmm,
        Variant::Cpmm,
        Variant::PumpSwap,
    ]
    .map(|v| v.program().to_string());
    let mut invoked = Vec::new();
    let log_programs = tx.logs.iter().flatten().filter_map(|line| {
        line.strip_prefix("Program ")?
            .split_once(" invoke [")
            .map(|(key, _)| key)
    });
    for key in log_programs.chain(tx.inner.iter().flatten().map(|i| i.program.as_str())) {
        if venues.iter().any(|v| v == key) && !invoked.contains(&key) {
            invoked.push(key);
        }
    }
    let program_key = program.to_string();
    let rank = invoked
        .iter()
        .position(|&key| key == program_key)
        .unwrap_or_default();
    if events.len() >= 8192 {
        return Err("too many swap events".into());
    }
    let mut ordinal = rank * 8192;
    for data in &events {
        // The recorded DLMM program emits Swap followed by Swap2Evt for the same fill.
        if pool.variant == Variant::Dlmm && data.starts_with(&LEGACY_SWAP) {
            if data.len() != 137 || legacy.replace(data).is_some() {
                return Err("invalid legacy swap".into());
            }
            continue;
        }
        if matches!(pool.variant, Variant::Clmm | Variant::Cpmm)
            && let Some(size) = pool.variant.fixed_size()
            && data.len() != size
        {
            return Err(format!("SwapEvent is {} bytes, got {}", size, data.len()));
        }
        let event = if pool.variant == Variant::PumpSwap {
            use invictus_protocols::pump::amm::{Event, event};
            let Event::Trade(trade) = event(data)? else {
                continue;
            };
            SwapEvent::PumpSwap(trade)
        } else {
            decode(pool.variant, program, data).map_err(|_| "unknown event layout")?
        };
        let mut row = Swap {
            pool: pool.address.clone(),
            signature: tx.signature.clone(),
            slot: tx.slot,
            ordinal,
            amount0: String::new(),
            amount1: String::new(),
            fee_ppb: None,
            sender: None,
            sqrt_price: None,
            tick: None,
            liquidity: None,
            active_bin_id: None,
            reserve0: None,
            reserve1: None,
        };
        // The database identity is transaction-wide. A different pool in the
        // same program still consumes its event ordinal.
        ordinal += 1;
        let transfer = "a token transfer fee is not modelled";
        let (forward, input, output): (bool, u128, u128) = match event {
            SwapEvent::Dlmm(e) => {
                if let Some(old) = legacy.take()
                    && (old[8..80] != data[8..80]
                        || old[80..88] != e.amount_in.to_le_bytes()
                        || old[88..96] != e.amount_out.to_le_bytes()
                        || old[96] != u8::from(e.swap_for_y))
                {
                    return Err("legacy swap mismatch".into());
                }
                if e.lb_pair.to_string() != pool.address {
                    continue;
                }
                row.sender = Some(e.from.to_string());
                row.active_bin_id = Some(e.end_bin_id);
                row.fee_ppb = Some(e.fee_bps.to_string());
                (e.swap_for_y, e.amount_in.into(), e.amount_out.into())
            }
            SwapEvent::Damm(e) => {
                if e.pool.to_string() != pool.address {
                    continue;
                }
                let r = e.swap_result;
                if e.included_transfer_fee_amount_in != r.included_fee_input_amount
                    || e.included_transfer_fee_amount_out != e.excluded_transfer_fee_amount_out
                {
                    return Err(transfer.into());
                }
                row.sqrt_price = Some(r.next_sqrt_price.to_string());
                (
                    e.trade_direction == 0,
                    r.included_fee_input_amount.into(),
                    u128::from(r.output_amount) + u128::from(r.referral_fee),
                )
            }
            SwapEvent::Clmm(e) => {
                if e.pool_state.to_string() != pool.address {
                    continue;
                }
                if e.transfer_fee0 != 0 || e.transfer_fee1 != 0 {
                    return Err(transfer.into());
                }
                row.sender = Some(e.sender.to_string());
                row.tick = Some(e.tick);
                row.sqrt_price = Some(e.sqrt_price_x64.to_string());
                row.liquidity = Some(e.liquidity.to_string());
                if e.zero_for_one {
                    (true, e.amount0.into(), e.amount1.into())
                } else {
                    (false, e.amount1.into(), e.amount0.into())
                }
            }
            SwapEvent::PumpSwap(e) => {
                if e.pool.to_string() != pool.address {
                    continue;
                }
                row.sender = Some(e.user.to_string());
                row.reserve0 = Some(e.reserves[0].to_string());
                row.reserve1 = Some(e.reserves[1].to_string());
                row.fee_ppb = Some((e.lp_fee_bps * 100_000).to_string());
                if e.sell {
                    (true, e.base.into(), e.quote.into())
                } else {
                    (false, e.quote.into(), e.base.into())
                }
            }
            SwapEvent::Cpmm(e) => {
                if e.pool_id.to_string() != pool.address {
                    continue;
                }
                if e.input_transfer_fee != 0 || e.output_transfer_fee != 0 {
                    return Err(transfer.into());
                }
                let forward = e.input_mint.to_string() == pool.token0;
                if !forward && e.output_mint.to_string() != pool.token0 {
                    return Err("neither mint of the swap is the pool’s first token".into());
                }
                let refusal = "the reserves the swap left cannot be derived";
                if !e.base_input {
                    return Err(refusal.into());
                }
                let (protocol, fund) = pool.fees.as_ref().and_then(Fees::rates).ok_or(refusal)?;
                let share = |rate| u128::from(e.trade_fee) * rate / 1_000_000u128;
                let creator = u128::from(e.creator_fee);
                let (cin, cout) = if e.creator_fee_on_input {
                    (creator, 0)
                } else {
                    (0, creator)
                };
                let left = (u128::from(e.input_vault_before) + u128::from(e.input_amount))
                    .checked_sub(share(protocol) + share(fund) + cin)
                    .ok_or(refusal)?;
                let right = u128::from(e.output_vault_before)
                    .checked_sub(u128::from(e.output_amount) + cout)
                    .ok_or(refusal)?;
                let (a, b) = if forward {
                    (left, right)
                } else {
                    (right, left)
                };
                row.reserve0 = Some(a.to_string());
                row.reserve1 = Some(b.to_string());
                (forward, e.input_amount.into(), e.output_amount.into())
            }
        };
        let paid = (-i128::try_from(output).map_err(|_| "amount overflow")?).to_string();
        (row.amount0, row.amount1) = if forward {
            (input.to_string(), paid)
        } else {
            (paid, input.to_string())
        };
        swaps.push(row);
    }
    if legacy.is_some() {
        return Err("missing Swap2Evt".into());
    }
    Ok(swaps)
}

#[test]
fn another_pool_in_the_same_transaction_keeps_its_ordinal() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../tests/fixtures/swaps.json")).unwrap();
    let case = cases
        .iter()
        .find(|c| c["pool"]["variant"] == "cpmm")
        .unwrap();
    let pool: Pool = serde_json::from_value(case["pool"].clone()).unwrap();
    let recorded: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let mut tx = recorded[case["index"].as_u64().unwrap() as usize].clone();
    let logs = tx.logs.as_mut().unwrap();
    let index = logs
        .iter()
        .position(|s| s.starts_with("Program data: "))
        .unwrap();
    let mut event = STANDARD
        .decode(logs[index].strip_prefix("Program data: ").unwrap())
        .unwrap();
    event[8] ^= 1;
    logs.insert(index, format!("Program data: {}", STANDARD.encode(event)));
    let swaps = extract(&pool, &tx).unwrap();
    assert_eq!(swaps.len(), 1);
    assert_eq!(swaps[0].ordinal, 1);
}

#[test]
fn routed_programs_have_distinct_event_ordinals() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../tests/fixtures/swaps.json")).unwrap();
    let recorded: Vec<Transaction> = serde_json::from_str(include_str!(
        "../../tests/fixtures/solana-transactions.json"
    ))
    .unwrap();
    let mut tx = recorded[2].clone();
    tx.logs
        .as_mut()
        .unwrap()
        .extend(recorded[5].logs.clone().unwrap());
    let first: Pool = serde_json::from_value(cases[2]["pool"].clone()).unwrap();
    let second: Pool = serde_json::from_value(cases[5]["pool"].clone()).unwrap();
    let a = extract(&first, &tx).unwrap();
    let b = extract(&second, &tx).unwrap();
    assert!(a[0].ordinal < b[0].ordinal);
}
