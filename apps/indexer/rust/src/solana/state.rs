use super::Account;
use invictus_protocols::{
    Int, Result, Variant,
    meteora::{damm, dlmm},
    raydium::{clmm, cpmm},
    solana,
};
use serde_json::{Value, json};

impl Account {
    pub(super) fn view(&self) -> solana::Account<'_> {
        solana::Account {
            owner: &self.owner,
            data: &self.data,
        }
    }
    fn amount(&self, program: &str) -> Result<u64> {
        if self.owner != program || self.data.len() != 165 || self.data[108] != 1 {
            return Err("vaults-missing");
        }
        Ok(u64::from_le_bytes(
            self.data[64..72].try_into().map_err(|_| "vaults-missing")?,
        ))
    }
}
pub struct PoolRead<'a> {
    pub pool_id: i64,
    pub slot: u64,
    pub observed_ms: u64,
    pub account: &'a Account,
    pub vaults: Option<[&'a Account; 2]>,
    pub trade_fee_rate: Option<u64>,
    pub creator_fee_rate: Option<u64>,
}
pub struct State(pub(crate) Value);
impl State {
    pub fn row(&self) -> &Value {
        &self.0
    }
}
fn q96(n: u128) -> String {
    (Int::from(n) << 32usize).to_string()
}
const BAD: &str = "undecodable";
pub fn state(read: PoolRead<'_>) -> Result<State> {
    let a = read.account.view();
    let mut row = json!({"pool_id":read.pool_id.to_string(),"block_number":read.slot.to_string(),"revision":read.slot.to_string(),"ms":read.observed_ms});
    let fee = |rate: u64| {
        rate.checked_mul(1000)
            .filter(|&n| n <= 1_000_000_000)
            .map(|n| n.to_string())
            .ok_or(BAD)
    };
    if a.owner == Variant::Dlmm.program().to_string() {
        let p = dlmm::decode_pool(a, a.owner).map_err(|_| BAD)?;
        row["active_bin_id"] = json!(p.active_id);
        row["extra"] = json!({"binStep":p.bin_step});
    } else if a.owner == Variant::Damm.program().to_string() {
        let p = damm::decode_pool(a, a.owner).map_err(|_| BAD)?;
        match p.collect_fee_mode {
            0 | 1 => (),
            2 => return Err("unsupported"),
            _ => return Err(BAD),
        }
        row["sqrt_price"] = q96(p.sqrt_price).into();
        row["liquidity"] = p.liquidity.to_string().into();
        if p.cliff_fee_numerator <= 1_000_000_000 {
            row["fee_ppb"] = p.cliff_fee_numerator.to_string().into()
        }
        row["extra"] = json!({"sqrtMinPrice":p.sqrt_min_price.to_string(),"sqrtMaxPrice":p.sqrt_max_price.to_string(),
        "activationPoint":p.activation_point.to_string(),"activationType":p.activation_type,"poolStatus":p.pool_status,
        "tokenAFlag":p.token_a_flag,"tokenBFlag":p.token_b_flag,"collectFeeMode":p.collect_fee_mode,"feeVersion":p.fee_version,
        "dynamicFee":p.dynamic_fee,"numberOfPeriod":p.number_of_period,"protocolFeePercent":p.protocol_fee_percent});
    } else if a.owner == Variant::Clmm.program().to_string() {
        let p = clmm::decode_pool(a, a.owner).map_err(|_| BAD)?;
        row["sqrt_price"] = q96(p.sqrt_price_x64).into();
        row["tick"] = json!(p.tick_current);
        row["liquidity"] = p.liquidity.to_string().into();
        if let Some(rate) = read.trade_fee_rate {
            row["fee_ppb"] = fee(rate)?.into()
        }
        row["extra"] = json!({"status":p.status,"openTime":p.open_time.to_string(),"feeOn":p.fee_on,"hasDynamicFee":p.has_dynamic_fee,"tickSpacing":p.tick_spacing});
    } else if a.owner == Variant::PumpSwap.program().to_string() {
        use invictus_protocols::pump::amm;
        let p = amm::pool(a)?;
        let [x, y] = read.vaults.ok_or("vaults-missing")?;
        for (vault, mint) in [(x, p.base_mint), (y, p.quote_mint)] {
            if !matches!(
                vault.owner.as_str(),
                "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
                    | "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
            ) || !vault.data.starts_with(mint.as_ref())
            {
                return Err("vaults-inconsistent");
            }
        }
        row["reserve0"] = x.amount(&x.owner)?.to_string().into();
        row["reserve1"] = amm::effective(y.amount(&y.owner)?, p.virtual_quote_reserves)?
            .to_string()
            .into();
        row["extra"] = json!({"virtualQuoteReserves":p.virtual_quote_reserves.to_string()});
    } else if a.owner == Variant::Cpmm.program().to_string() {
        let p = cpmm::decode_pool(a, a.owner).map_err(|_| BAD)?;
        let [x, y] = read.vaults.ok_or("vaults-missing")?;
        let net = |amount: u64, a: u64, b: u64, c: u64| {
            amount
                .checked_sub(a)
                .and_then(|x| x.checked_sub(b))
                .and_then(|x| x.checked_sub(c))
                .map(|x| x.to_string())
                .ok_or("vaults-inconsistent")
        };
        row["reserve0"] = net(
            x.amount(&p.token0_program)?,
            p.protocol_fees0,
            p.fund_fees0,
            p.creator_fees0,
        )?
        .into();
        row["reserve1"] = net(
            y.amount(&p.token1_program)?,
            p.protocol_fees1,
            p.fund_fees1,
            p.creator_fees1,
        )?
        .into();
        row["extra"] = json!({"status":p.status,"openTime":p.open_time.to_string(),"token0Program":p.token0_program,"token1Program":p.token1_program});
        if let (Some(trade), Some(creator)) = (read.trade_fee_rate, read.creator_fee_rate) {
            row["fee_ppb"] = fee(trade)?.into();
            row["extra"]["creatorFeeRate"] = creator.to_string().into();
            row["extra"]["enableCreatorFee"] = json!(p.enable_creator_fee);
            row["extra"]["creatorFeeOn"] = json!(p.creator_fee_on);
        }
    } else {
        return Err("unknown-program");
    }
    Ok(State(row))
}
