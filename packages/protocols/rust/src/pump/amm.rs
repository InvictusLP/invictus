//! PumpSwap v2 retains protocol and creator fees in the vault. The signed
//! virtual quote adjustment excludes them from the price, even before sweep.
//! See pump-public-docs/docs/VIRTUAL_QUOTE_RESERVES_FEE_ADJUSTMENT.md.
use super::layouts::*;
use crate::{
    Result,
    solana::{Account, BAD},
};
use solana_pubkey::Pubkey;

pub fn pool(account: Account<'_>) -> Result<Pool> {
    if account.owner != PROGRAM.to_string() {
        return Err("wrong-owner");
    }
    let p = Pool::decode(account.data).ok_or(BAD)?;
    if p.base_mint == p.quote_mint || p.pool_base_token_account == p.pool_quote_token_account {
        return Err(BAD);
    }
    Ok(p)
}
pub fn effective(vault: u64, adjustment: i128) -> Result<u64> {
    i128::from(vault)
        .checked_add(adjustment)
        .and_then(|v| v.try_into().ok())
        .ok_or(BAD)
}
#[derive(Debug, PartialEq)]
pub struct Trade {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub sell: bool,
    pub base: u64,
    pub quote: u64,
    pub reserves: [u64; 2],
    pub lp_fee_bps: u64,
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Trade(Trade),
    Create(Box<CreatePoolEvent>),
    Deposit(DepositEvent),
    Withdraw(WithdrawEvent),
}

pub fn event(data: &[u8]) -> Result<Event> {
    // Bound Borsh's sole variable field before it can allocate.
    let trade = if data.starts_with(&BuyEvent::TAG) {
        if data.len() > 486 + "buy_exact_quote_in_v2".len() {
            return Err(BAD);
        }
        let e = BuyEvent::decode(data).ok_or(BAD)?;
        if !matches!(
            e.ix_name.as_str(),
            "buy" | "buy_v2" | "buy_exact_quote_in" | "buy_exact_quote_in_v2"
        ) || e.quote_amount_in.checked_add(e.lp_fee) != Some(e.quote_amount_in_with_lp_fee)
        {
            return Err(BAD);
        }
        let quote = e.quote_amount_in_with_lp_fee;
        Trade {
            pool: e.pool,
            user: e.user,
            sell: false,
            base: e.base_amount_out,
            quote,
            reserves: [
                e.pool_base_token_reserves
                    .checked_sub(e.base_amount_out)
                    .ok_or(BAD)?,
                effective(e.pool_quote_token_reserves, e.virtual_quote_reserves)?
                    .checked_add(quote)
                    .ok_or(BAD)?,
            ],
            lp_fee_bps: e.lp_fee_basis_points,
        }
    } else if data.starts_with(&SellEvent::TAG) {
        let e = SellEvent::decode(data).ok_or(BAD)?;
        let quote = e.quote_amount_out.checked_sub(e.lp_fee).ok_or(BAD)?;
        if quote != e.quote_amount_out_without_lp_fee {
            return Err(BAD);
        }
        Trade {
            pool: e.pool,
            user: e.user,
            sell: true,
            base: e.base_amount_in,
            quote,
            reserves: [
                e.pool_base_token_reserves
                    .checked_add(e.base_amount_in)
                    .ok_or(BAD)?,
                effective(e.pool_quote_token_reserves, e.virtual_quote_reserves)?
                    .checked_sub(quote)
                    .ok_or(BAD)?,
            ],
            lp_fee_bps: e.lp_fee_basis_points,
        }
    } else if let Some(e) = CreatePoolEvent::decode(data) {
        return Ok(Event::Create(Box::new(e)));
    } else if let Some(e) = DepositEvent::decode(data) {
        return Ok(Event::Deposit(e));
    } else if let Some(e) = WithdrawEvent::decode(data) {
        return Ok(Event::Withdraw(e));
    } else {
        return Err("unknown-event");
    };
    if trade.base == 0
        || trade.quote == 0
        || trade.reserves.contains(&0)
        || trade.lp_fee_bps > 10000
    {
        return Err(BAD);
    }
    Ok(Event::Trade(trade))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_idl_layouts_and_signed_quote_adjustment() {
        assert_eq!(effective(101, -1), Ok(100));
        assert!(effective(100, -101).is_err());
        assert!(effective(1, i128::MAX).is_err());
        for (tag, size) in [
            (CreatePoolEvent::TAG, 344),
            (WithdrawEvent::TAG, 256),
            (DepositEvent::TAG, 256),
        ] {
            let mut data = tag.to_vec();
            data.resize(size, 0);
            assert!(event(&data).is_ok());
            data.push(0);
            assert!(event(&data).is_err());
        }
        let mut bytes = Pool::TAG.to_vec();
        bytes.resize(287, 0);
        bytes[43] = 1;
        bytes[139] = 2;
        let owner = PROGRAM.to_string();
        let p = pool(Account {
            owner: &owner,
            data: &bytes,
        })
        .unwrap();
        assert_eq!(p.base_mint.to_bytes()[0], 1);
        assert!(
            pool(Account {
                owner: "",
                data: &bytes
            })
            .is_err()
        );
        let mut data = SellEvent::TAG.to_vec();
        data.resize(441, 0);
        let mut sell = SellEvent::decode(&data).unwrap();
        sell.pool_base_token_reserves = 100;
        sell.pool_quote_token_reserves = 1000;
        sell.virtual_quote_reserves = -9;
        sell.base_amount_in = 10;
        sell.quote_amount_out = 90;
        sell.lp_fee = 1;
        sell.quote_amount_out_without_lp_fee = 89;
        data[8..].copy_from_slice(&borsh::to_vec(&sell).unwrap());
        let Event::Trade(t) = event(&data).unwrap() else {
            panic!()
        };
        assert_eq!(t.reserves, [110, 902]);
        assert_eq!(t.quote, 89);
        let mut data = BuyEvent::TAG.to_vec();
        data.resize(486, 0);
        let mut buy = BuyEvent::decode(&data).unwrap();
        buy.ix_name = "buy_v2".into();
        buy.pool_base_token_reserves = 100;
        buy.pool_quote_token_reserves = 1000;
        buy.virtual_quote_reserves = -10;
        buy.base_amount_out = 10;
        buy.quote_amount_in = 110;
        buy.lp_fee = 1;
        buy.quote_amount_in_with_lp_fee = 111;
        data.truncate(8);
        data.extend(borsh::to_vec(&buy).unwrap());
        let Event::Trade(t) = event(&data).unwrap() else {
            panic!()
        };
        assert_eq!(t.reserves, [90, 1101]);
        assert!(!t.sell);
        data.pop();
        assert!(event(&data).is_err());
    }
}
