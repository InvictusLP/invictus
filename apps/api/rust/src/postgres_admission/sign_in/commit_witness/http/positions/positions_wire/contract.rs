use super::super::owned_open_positions::RecordedState;
use super::*;

fn row(index: u8) -> RecordedPosition {
    let reverse = index == 2;
    let long = format!("900719925474099300000000000000000{index}");
    RecordedPosition {
        holding_id: format!("40000000-0000-4000-8000-00000000000{index}"),
        position_id: index.to_string(),
        pool_id: index.to_string(),
        base_token_id: if reverse { "2" } else { "1" }.into(),
        quote_token_id: if reverse { "1" } else { "2" }.into(),
        opened_at: "1790812800.125000".into(),
        capital_usd: Some("10".into()),
        caip2: "eip155:8453".into(),
        protocol: "uniswap".into(),
        variant: "v3".into(),
        deployment: "base".into(),
        pool_ref_hex: format!("{index:040x}"),
        position_ref_hex: format!("{:02x}", 41 + index),
        range_lower: Some(-60),
        range_upper: Some(60),
        pool_tick: 0,
        in_range: true,
        wallet_vm: "evm".into(),
        wallet_address_hex: "aa".repeat(20),
        wallet_label: Some("Fixture A".into()),
        wallet_kind: "embedded".into(),
        base_decimals: if reverse { 6 } else { 18 },
        quote_decimals: if reverse { 18 } else { 6 },
        base_units: if reverse { "1".into() } else { long.clone() },
        quote_units: if reverse { long } else { "0".into() },
        stored_value_usd: if reverse { None } else { Some("0".into()) },
        stored_value_state: if reverse {
            RecordedState::Unavailable
        } else {
            RecordedState::Exact
        },
        valuation_written_at: "1790899200.000000".into(),
        source_block: "123".into(),
    }
}

fn metadata() -> Vec<PoolMetadata> {
    let a = TokenRef {
        chain: "base",
        address: format!("0x{}", "11".repeat(20)),
        symbol: "AX18".into(),
        name: "Token A".into(),
        logo: None,
        decimals: 18,
    };
    let q = TokenRef {
        chain: "base",
        address: format!("0x{}", "22".repeat(20)),
        symbol: "QX6".into(),
        name: "Token Q".into(),
        logo: None,
        decimals: 6,
    };
    vec![
        PoolMetadata {
            pool_id: "1".into(),
            base_token_id: "1".into(),
            quote_token_id: "2".into(),
            base: a.clone(),
            quote: q.clone(),
            tick_spacing: 60,
        },
        PoolMetadata {
            pool_id: "2".into(),
            base_token_id: "2".into(),
            quote_token_id: "1".into(),
            base: q,
            quote: a,
            tick_spacing: 60,
        },
    ]
}

fn ready(rows: Vec<RecordedPosition>) -> ReadPositions {
    ReadPositions::Ready {
        rows,
        next_internal_holding_id: None,
        next_wire_cursor: None,
    }
}

const SNAPSHOT: u64 = 1790985600;

#[test]
fn wire_matches_independently_validated_frontend_golden() {
    let b = row(2);
    let result = ReadPositions::Ready {
        next_internal_holding_id: Some(b.holding_id.clone()),
        next_wire_cursor: Some("QAAAAAAAQACAAAAAAAAAAg".into()),
        rows: vec![row(1), b],
    };
    let page = project_positions(result, &metadata(), SNAPSHOT, 20).unwrap();
    let wire = serde_json::to_value(page).unwrap();
    let expected: serde_json::Value =
        serde_json::from_str(include_str!("positions_wire_expected.json")).unwrap();
    assert_eq!(wire, expected);
    assert!(!wire.to_string().contains("40000000-0000-4000-8000-"));
    assert_eq!(wire["positions"][0]["valueUsd"]["status"], "unavailable");
    assert_eq!(wire["positions"][0]["amounts"]["quote"], "0");
}

#[test]
fn absent_or_mismatched_registry_metadata_is_not_a_positive_page() {
    assert_eq!(
        project_positions(ready(vec![row(1)]), &[], SNAPSHOT, 20).err(),
        Some(WireError::Metadata)
    );
    let mut bad = metadata();
    bad[0].base_token_id = "999".into();
    assert_eq!(
        project_positions(ready(vec![row(1)]), &bad, SNAPSHOT, 20).err(),
        Some(WireError::Metadata)
    );
    let mut bad = row(1);
    bad.wallet_label = None;
    assert_eq!(
        project_positions(ready(vec![bad]), &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Metadata)
    );
}

#[test]
fn forbidden_scope_missing_amount_or_fabricated_clock_refuses() {
    assert_eq!(
        project_positions(ReadPositions::Unavailable, &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::NotReady)
    );
    let mut bad = row(1);
    bad.caip2 = "eip155:1".into();
    assert_eq!(
        project_positions(ready(vec![bad]), &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Identity)
    );
    let mut bad = row(1);
    bad.base_units = "0.000001".into();
    assert_eq!(
        project_positions(ready(vec![bad]), &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Amount)
    );
    let mut bad = row(1);
    bad.valuation_written_at = "1790985600.000001".into();
    assert_eq!(
        project_positions(ready(vec![bad]), &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Time)
    );
}

#[test]
fn incomplete_duplicate_or_mismatched_next_cursors_refuse() {
    let a = row(1);
    let wrong = ReadPositions::Ready {
        next_internal_holding_id: Some(row(2).holding_id),
        next_wire_cursor: Some("QAAAAAAAQACAAAAAAAAAAg".into()),
        rows: vec![a],
    };
    assert_eq!(
        project_positions(wrong, &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Cursor)
    );
    let a = row(1);
    let incomplete = ReadPositions::Ready {
        next_internal_holding_id: Some(a.holding_id.clone()),
        next_wire_cursor: None,
        rows: vec![a],
    };
    assert_eq!(
        project_positions(incomplete, &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Cursor)
    );
    assert_eq!(
        project_positions(ready(vec![row(1), row(1)]), &metadata(), SNAPSHOT, 20).err(),
        Some(WireError::Identity)
    );
}
