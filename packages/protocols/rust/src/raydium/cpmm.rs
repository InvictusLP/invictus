use crate::{Int, Result, div, solana::*};
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Swap {
    pub pool: String,
    pub input_vault_before: u64,
    pub output_vault_before: u64,
    pub input_amount: u64,
    pub output_amount: u64,
    pub input_transfer_fee: u64,
    pub output_transfer_fee: u64,
    pub base_input: bool,
    pub input_mint: String,
    pub output_mint: String,
    pub trade_fee: u64,
    pub creator_fee: u64,
    pub creator_fee_on_input: bool,
}
pub fn decode_swap(data: &[u8]) -> Result<Swap> {
    if !data.starts_with(&[0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2]) {
        return Err("unknown-event");
    }
    let variant = crate::Variant::Cpmm;
    let Ok(crate::SwapEvent::Cpmm(event)) = crate::decode(variant, variant.program(), data) else {
        return Err(BAD);
    };
    Ok(Swap {
        pool: event.pool_id.to_string(),
        input_vault_before: event.input_vault_before,
        output_vault_before: event.output_vault_before,
        input_amount: event.input_amount,
        output_amount: event.output_amount,
        input_transfer_fee: event.input_transfer_fee,
        output_transfer_fee: event.output_transfer_fee,
        base_input: event.base_input,
        input_mint: event.input_mint.to_string(),
        output_mint: event.output_mint.to_string(),
        trade_fee: event.trade_fee,
        creator_fee: event.creator_fee,
        creator_fee_on_input: event.creator_fee_on_input,
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pool {
    pub amm_config: String,
    pub token0_vault: String,
    pub token1_vault: String,
    pub token0_mint: String,
    pub token1_mint: String,
    pub token0_program: String,
    pub token1_program: String,
    pub observation_key: String,
    pub status: u8,
    pub lp_supply: u64,
    pub protocol_fees0: u64,
    pub protocol_fees1: u64,
    pub fund_fees0: u64,
    pub fund_fees1: u64,
    pub open_time: u64,
    pub creator_fee_on: u8,
    pub enable_creator_fee: bool,
    pub creator_fees0: u64,
    pub creator_fees1: u64,
}
pub fn decode_pool(account: Account<'_>, program: &str) -> Result<Pool> {
    let d = account.check(
        program,
        [0xf7, 0xed, 0xe3, 0xf5, 0xd7, 0xc3, 0xde, 0x46],
        637,
    )?;
    if d.0[389] > 2 {
        return Err(BAD);
    }
    Ok(Pool {
        amm_config: d.key(8),
        token0_vault: d.key(72),
        token1_vault: d.key(104),
        token0_mint: d.key(168),
        token1_mint: d.key(200),
        token0_program: d.key(232),
        token1_program: d.key(264),
        observation_key: d.key(296),
        status: d.0[329],
        lp_supply: d.u64(333),
        protocol_fees0: d.u64(341),
        protocol_fees1: d.u64(349),
        fund_fees0: d.u64(357),
        fund_fees1: d.u64(365),
        open_time: d.u64(373),
        creator_fee_on: d.0[389],
        enable_creator_fee: d.flag(390)?,
        creator_fees0: d.u64(397),
        creator_fees1: d.u64(405),
    })
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub disable_create_pool: bool,
    pub trade_fee_rate: u64,
    pub protocol_fee_rate: u64,
    pub fund_fee_rate: u64,
    pub creator_fee_rate: u64,
}
pub fn decode_config(account: Account<'_>, program: &str) -> Result<Config> {
    let d = account.check(
        program,
        [0xda, 0xf4, 0x21, 0x68, 0xcb, 0xcb, 0x2b, 0x6f],
        236,
    )?;
    Ok(Config {
        disable_create_pool: d.flag(9)?,
        trade_fee_rate: d.u64(12),
        protocol_fee_rate: d.u64(20),
        fund_fee_rate: d.u64(28),
        creator_fee_rate: d.u64(108),
    })
}

const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const FEE_DENOMINATOR: u32 = 1_000_000;

/// What a swap reads of a pool and its config. The reserves are the vaults less the fees the pool holds in them.
#[derive(Debug, Clone)]
pub struct Curve<'a> {
    pub status: u8,
    pub open_time: u64,
    /// The token programs of token 0 and token 1.
    pub programs: [&'a str; 2],
    pub reserves: [Int; 2],
    pub trade_fee_rate: u64,
    /// Zero for a pool whose creator takes no fee.
    pub creator_fee_rate: u64,
    pub creator_fee_on: u8,
}

/// What a swap does, in base units.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quote {
    pub amount_out: Int,
    pub trade_fee: Int,
    pub creator_fee: Int,
    /// The creator's fee is taken from the input; else from the output.
    pub creator_on_input: bool,
}

/// `swap_base_input` of the program's curve calculator, for token 0 in (`zero_for_one`) or token 1 in, at `now` (Unix
/// seconds). A mint of another token program than the classic one carries transfer fees and is `unsupported`.
pub fn quote_base_input(
    curve: &Curve<'_>,
    amount_in: &Int,
    zero_for_one: bool,
    now: u64,
) -> Result<Quote> {
    if curve.status & 4 != 0 || now < curve.open_time {
        return Err("inactive");
    }
    if curve.programs != [TOKEN_PROGRAM; 2] {
        return Err("unsupported");
    }
    if amount_in <= &Int::ZERO || amount_in.bits() > 64 {
        return Err("overflow");
    }
    if curve.reserves.iter().any(|reserve| reserve < &Int::ZERO) {
        return Err("insufficient-vault");
    }
    let [reserve0, reserve1] = &curve.reserves;
    let (reserve_in, reserve_out) = if zero_for_one {
        (reserve0, reserve1)
    } else {
        (reserve1, reserve0)
    };
    let take = |amount: &Int, rate: &Int| div(amount * rate, FEE_DENOMINATOR.into(), true);
    let (trade, creator) = (
        Int::from(curve.trade_fee_rate),
        Int::from(curve.creator_fee_rate),
    );
    let creator_on_input = match curve.creator_fee_on {
        0 => true,
        1 => zero_for_one,
        _ => !zero_for_one,
    };
    let (trade_fee, mut creator_fee) = if creator_on_input {
        let rates = &trade + &creator;
        let total = take(amount_in, &rates);
        let creator_fee = if rates == Int::ZERO {
            Int::ZERO
        } else {
            &total * &creator / rates
        };
        (total - &creator_fee, creator_fee)
    } else {
        (take(amount_in, &trade), Int::ZERO)
    };
    let kept = amount_in - &trade_fee - &creator_fee;
    if kept < Int::ZERO {
        return Err("overflow");
    }
    let depth = reserve_in + &kept;
    let mut amount_out = if depth == Int::ZERO {
        Int::ZERO
    } else {
        reserve_out * kept / depth
    };
    if !creator_on_input {
        creator_fee = take(&amount_out, &creator);
        amount_out -= &creator_fee;
    }
    if amount_out <= Int::ZERO {
        return Err("zero-output");
    }
    if amount_out.bits() > 64 {
        return Err("overflow");
    }
    Ok(Quote {
        amount_out,
        trade_fee,
        creator_fee,
        creator_on_input,
    })
}
