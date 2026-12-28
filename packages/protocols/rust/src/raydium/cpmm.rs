use crate::{Result, solana::*};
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
    let d = Layout::event(data, [0x40, 0xc6, 0xcd, 0xe8, 0x26, 0x08, 0x71, 0xe2], 170)?;
    Ok(Swap {
        pool: d.key(8),
        input_vault_before: d.u64(40),
        output_vault_before: d.u64(48),
        input_amount: d.u64(56),
        output_amount: d.u64(64),
        input_transfer_fee: d.u64(72),
        output_transfer_fee: d.u64(80),
        base_input: d.flag(88)?,
        input_mint: d.key(89),
        output_mint: d.key(121),
        trade_fee: d.u64(153),
        creator_fee: d.u64(161),
        creator_fee_on_input: d.flag(169)?,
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
