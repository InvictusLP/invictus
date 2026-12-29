use invictus_carbon_events::{
    Result,
    meteora::{damm, dlmm},
    raydium::{clmm, cpmm},
};
fn bytes(s: &str) -> Vec<u8> {
    let hex = s
        .split('z')
        .enumerate()
        .map(|(i, v)| {
            if i % 2 == 0 {
                v.to_string()
            } else {
                "0".repeat(v.parse().unwrap())
            }
        })
        .collect::<String>();
    alloy_primitives::hex::decode(hex).unwrap()
}
#[test]
fn events() {
    for line in include_str!("fixtures/solana.txt").lines() {
        let v: Vec<_> = line.split('|').collect();
        assert_eq!(event(v[0], &bytes(v[1])).unwrap_or_else(String::from), v[2]);
    }
}
fn event(k: &str, data: &[u8]) -> Result<String> {
    Ok(match k {
        "clmm" => {
            let e = clmm::decode_swap(data)?;
            format!(
                "{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                e.pool,
                e.sender,
                e.token_account0,
                e.token_account1,
                e.amount0,
                e.transfer_fee0,
                e.amount1,
                e.transfer_fee1,
                e.zero_for_one,
                e.sqrt_price_x64,
                e.liquidity,
                e.tick,
                e.trade_fee0,
                e.trade_fee1
            )
        }
        "cpmm" => {
            let e = cpmm::decode_swap(data)?;
            format!(
                "{},{},{},{},{},{},{},{},{},{},{},{},{}",
                e.pool,
                e.input_vault_before,
                e.output_vault_before,
                e.input_amount,
                e.output_amount,
                e.input_transfer_fee,
                e.output_transfer_fee,
                e.base_input,
                e.input_mint,
                e.output_mint,
                e.trade_fee,
                e.creator_fee,
                e.creator_fee_on_input
            )
        }
        "dlmm" => {
            let e = dlmm::decode_swap(data)?;
            format!(
                "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                e.pool,
                e.trader,
                e.start_bin_id,
                e.end_bin_id,
                e.swap_for_y,
                e.fee_rate,
                e.amount_in,
                e.amount_left,
                e.amount_out,
                e.mm_fee,
                e.protocol_fee,
                e.limit_order_fee,
                e.host_fee,
                e.fees_on_input,
                e.fees_on_token_x
            )
        }
        "damm" => {
            let e = damm::decode_swap(data)?;
            format!(
                "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                e.pool,
                e.a_to_b,
                e.collect_fee_mode,
                e.has_referral,
                e.amount0,
                e.amount1,
                e.swap_mode,
                e.included_fee_input_amount,
                e.excluded_fee_input_amount,
                e.amount_left,
                e.output_amount,
                e.next_sqrt_price,
                e.claiming_fee,
                e.protocol_fee,
                e.compounding_fee,
                e.referral_fee,
                e.included_transfer_fee_amount_in,
                e.included_transfer_fee_amount_out,
                e.excluded_transfer_fee_amount_out,
                e.current_timestamp,
                e.reserve_a_amount,
                e.reserve_b_amount
            )
        }
        _ => panic!(),
    })
}
