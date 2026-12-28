//! Attribution and exact balance changes for one normalized @invictus/chains transaction.
use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::{SwapEvent, Variant, decode};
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
    protocol_fee_rate: String,
    fund_fee_rate: String,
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
    pool: String,
    signature: String,
    slot: u64,
    ordinal: usize,
    amount0: String,
    amount1: String,
    fee_ppb: Option<String>,
    sender: Option<String>,
    sqrt_price: Option<String>,
    tick: Option<i32>,
    liquidity: Option<String>,
    active_bin_id: Option<i32>,
    reserve0: Option<String>,
    reserve1: Option<String>,
}

fn logged(lines: &[String], program: &str) -> Result<Vec<Vec<u8>>, String> {
    let mut stack = Vec::new();
    let mut out = Vec::new();
    for line in lines {
        if line == "Log truncated" {
            return Err("transaction logs are truncated".into());
        }
        if let Some(data) = line.strip_prefix("Program data: ") {
            if stack.is_empty() {
                return Err("unattributed event".into());
            }
            if stack.last() == Some(&program) {
                out.push(STANDARD.decode(data).map_err(|_| "bad base64")?)
            }
        } else if let Some((key, action)) = line
            .strip_prefix("Program ")
            .and_then(|s| s.split_once(' '))
        {
            if key.ends_with(':') {
                continue;
            }
            if action.starts_with("invoke") {
                if stack.len() >= 16
                    || action != format!("invoke [{}]", stack.len() + 1)
                    || key.parse::<Pubkey>().is_err()
                {
                    return Err("invalid invocation".into());
                }
                stack.push(key);
            } else if action == "success" || action.starts_with("failed") {
                if stack.pop() != Some(key) || (action != "success" && key == program) {
                    return Err("unproven invocation".into());
                }
            }
        }
    }
    if !stack.is_empty() || lines.is_empty() {
        return Err("incomplete logs".into());
    }
    Ok(out)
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
        Variant::Dlmm | Variant::Damm => inner(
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
    for data in &events {
        // The recorded DLMM program emits Swap followed by Swap2Evt for the same fill.
        if pool.variant == Variant::Dlmm && data.starts_with(&LEGACY_SWAP) {
            if data.len() != 137 || legacy.replace(data).is_some() {
                return Err("invalid legacy swap".into());
            }
            continue;
        }
        if matches!(pool.variant, Variant::Clmm | Variant::Cpmm)
            && data.len() != pool.variant.size()
        {
            return Err(format!(
                "SwapEvent is {} bytes, got {}",
                pool.variant.size(),
                data.len()
            ));
        }
        let event = decode(pool.variant, program, data).map_err(|_| "unknown event layout")?;
        let mut row = Swap {
            pool: pool.address.clone(),
            signature: tx.signature.clone(),
            slot: tx.slot,
            ordinal: swaps.len(),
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
