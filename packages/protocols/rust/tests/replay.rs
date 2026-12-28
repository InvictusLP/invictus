use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::{DecodeError, SwapEvent, Variant, decode};
use serde_json::Value;
use solana_pubkey::Pubkey;

fn fixture(raw: &str) -> Value {
    serde_json::from_str(raw).expect("recorded fixture")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().expect("recorded string")
}

fn amount(value: &Value, key: &str) -> u128 {
    text(value, key).parse().expect("exact recorded integer")
}

fn flag(value: &Value, key: &str) -> bool {
    value[key].as_bool().expect("recorded flag")
}

fn replay(variant: Variant, program: Pubkey, row: &Value) -> SwapEvent {
    let bytes = STANDARD.decode(text(row, "event")).expect("event bytes");
    let swap = decode(variant, program, &bytes).expect("valid recorded swap");
    assert_eq!(decode(variant, program, &bytes).as_ref(), Ok(&swap));

    let mut corrupt = bytes.clone();
    corrupt[0] ^= 1;
    for bad in [&corrupt, &bytes[..bytes.len() - 1]] {
        assert_eq!(
            decode(variant, program, bad),
            Err(DecodeError::InvalidEvent)
        );
    }
    corrupt.copy_from_slice(&bytes);
    corrupt.push(0);
    assert_eq!(
        decode(variant, program, &corrupt),
        Err(DecodeError::InvalidEvent)
    );
    assert_eq!(
        decode(variant, Pubkey::default(), &bytes),
        Err(DecodeError::WrongProgram)
    );
    swap
}

#[test]
fn dlmm() {
    let rows = fixture(include_str!("../../tests/fixtures/meteora-dlmm-swaps.json"));
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 6);
    for row in rows {
        let SwapEvent::Dlmm(event) = replay(Variant::Dlmm, Variant::Dlmm.program(), row) else {
            panic!("DLMM event")
        };
        assert_eq!(event.lb_pair.to_string(), text(row, "pool"));
        assert_eq!(
            i64::from(event.start_bin_id),
            row["startBinId"].as_i64().unwrap()
        );
        assert_eq!(
            i64::from(event.end_bin_id),
            row["endBinId"].as_i64().unwrap()
        );
        assert_eq!(event.swap_for_y, flag(row, "swapForY"));
        assert_eq!(event.fee_bps, amount(row, "feeRate"));
        assert_eq!(u128::from(event.amount_in), amount(row, "amountIn"));
        assert_eq!(u128::from(event.amount_out), amount(row, "amountOut"));
    }
}

#[test]
fn damm() {
    let fixture = fixture(include_str!("../../tests/fixtures/meteora-damm-swaps.json"));
    let rows = fixture["swaps"].as_array().unwrap();
    let program = text(&fixture, "program").parse().unwrap();
    assert_eq!(rows.len(), 3);
    for row in rows {
        let SwapEvent::Damm(event) = replay(Variant::Damm, program, row) else {
            panic!("DAMM v2 event")
        };
        assert_eq!(event.pool.to_string(), text(&fixture, "pool"));
        assert_eq!(event.trade_direction == 0, flag(row, "aToB"));
        assert_eq!(event.has_referral, flag(row, "hasReferral"));
        assert_eq!(
            u128::from(event.included_transfer_fee_amount_in),
            amount(row, "amountIn")
        );
        assert_eq!(
            u128::from(event.swap_result.output_amount)
                + u128::from(event.swap_result.referral_fee),
            amount(row, "amountOut")
        );
        assert_eq!(
            event.swap_result.next_sqrt_price,
            amount(row, "afterSqrtPrice")
        );
    }

    let mut bytes = STANDARD.decode(text(&rows[0], "event")).unwrap();
    for (offset, invalid) in [(40, 2), (41, 3), (42, 2), (59, 3)] {
        let original = bytes[offset];
        bytes[offset] = invalid;
        assert_eq!(
            decode(Variant::Damm, program, &bytes),
            Err(DecodeError::InvalidEvent)
        );
        bytes[offset] = original;
    }
}

#[test]
fn cpmm() {
    let rows = fixture(include_str!("../../tests/fixtures/raydium-cpmm-swaps.json"));
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 5);
    for row in rows {
        let SwapEvent::Cpmm(event) = replay(Variant::Cpmm, Variant::Cpmm.program(), row) else {
            panic!("CPMM event")
        };
        assert_eq!(
            u128::from(event.input_vault_before),
            amount(row, "inputVaultBefore")
        );
        assert_eq!(
            u128::from(event.output_vault_before),
            amount(row, "outputVaultBefore")
        );
        assert_eq!(u128::from(event.input_amount), amount(row, "inputAmount"));
        assert_eq!(u128::from(event.output_amount), amount(row, "outputAmount"));
        assert_eq!(u128::from(event.trade_fee), amount(row, "tradeFee"));
        assert_eq!(u128::from(event.creator_fee), amount(row, "creatorFee"));
        assert_eq!(event.creator_fee_on_input, flag(row, "creatorFeeOnInput"));
        assert_eq!(event.input_mint.to_string(), text(row, "inputMint"));
        assert_eq!(event.output_mint.to_string(), text(row, "outputMint"));
    }
}

#[test]
fn clmm() {
    let fixture = fixture(include_str!("../../tests/fixtures/raydium-clmm-swaps.json"));
    let rows = fixture["swaps"].as_array().unwrap();
    let program = text(&fixture, "program").parse().unwrap();
    // The two trade fee words from the recorded event bytes, in fixture order.
    let fees = [(0, 7_700), (456_911, 0), (0, 9_805), (0, 38_089)];
    assert_eq!(rows.len(), fees.len());
    for (row, fees) in rows.iter().zip(fees) {
        let SwapEvent::Clmm(event) = replay(Variant::Clmm, program, row) else {
            panic!("CLMM event")
        };
        assert_eq!(event.pool_state.to_string(), text(&fixture, "pool"));
        assert_eq!(event.zero_for_one, flag(row, "zeroForOne"));
        let (input, output) = if event.zero_for_one {
            (event.amount0, event.amount1)
        } else {
            (event.amount1, event.amount0)
        };
        assert_eq!(u128::from(input), amount(row, "amountIn"));
        assert_eq!(u128::from(output), amount(row, "amountOut"));
        assert_eq!(event.sqrt_price_x64, amount(&row["after"], "sqrtPriceX64"));
        assert_eq!(event.liquidity, amount(&row["after"], "liquidity"));
        assert_eq!(
            i64::from(event.tick),
            row["after"]["tickCurrent"].as_i64().unwrap()
        );
        assert_eq!((event.trade_fee0, event.trade_fee1), fees);

        let mut bytes = STANDARD.decode(text(row, "event")).unwrap();
        assert_eq!(bytes.len(), 221);
        assert_eq!(
            decode(Variant::Clmm, program, &bytes[..205]),
            Err(DecodeError::InvalidEvent)
        );
        bytes[168] = 2;
        assert_eq!(
            decode(Variant::Clmm, program, &bytes),
            Err(DecodeError::InvalidEvent)
        );
    }
}

#[test]
fn raydium_clmm_rejects_out_of_domain_post_swap_price_and_tick() {
    let archive = fixture(include_str!("../../tests/fixtures/raydium-clmm-swaps.json"));
    let recorded = STANDARD
        .decode(text(&archive["swaps"][0], "event"))
        .unwrap();
    let program = text(&archive, "program").parse().unwrap();
    assert!(decode(Variant::Clmm, program, &recorded).is_ok());

    // Anchor discriminator, 4 Pubkeys, 4 u64 fields, one bool.
    const PRICE: usize = 8 + 4 * 32 + 4 * 8 + 1;
    // The price and liquidity are u128; the tick follows them.
    const TICK: usize = PRICE + 2 * 16;
    assert_eq!(
        u128::from_le_bytes(recorded[PRICE..PRICE + 16].try_into().unwrap()),
        amount(&archive["swaps"][0]["after"], "sqrtPriceX64")
    );
    assert_eq!(
        i64::from(i32::from_le_bytes(
            recorded[TICK..TICK + 4].try_into().unwrap()
        )),
        archive["swaps"][0]["after"]["tickCurrent"]
            .as_i64()
            .unwrap()
    );

    let cases = [
        (PRICE, 4_295_048_015u128.to_le_bytes().to_vec()),
        (
            PRICE,
            79_226_673_521_066_979_257_578_248_092u128
                .to_le_bytes()
                .to_vec(),
        ),
        (TICK, (-443_637_i32).to_le_bytes().to_vec()),
        (TICK, 443_637_i32.to_le_bytes().to_vec()),
    ];
    let rejected = cases.map(|(offset, value)| {
        let mut candidate = recorded.clone();
        candidate[offset..offset + value.len()].copy_from_slice(&value);
        decode(Variant::Clmm, program, &candidate) == Err(DecodeError::InvalidEvent)
    });
    assert_eq!(rejected, [true; 4], "impossible Raydium CLMM price or tick");
}
