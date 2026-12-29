use base64::{Engine, engine::general_purpose::STANDARD};
use invictus_carbon_events::{
    SwapEvent, Variant,
    clmm_trace::{FrameError, TraceError, inspect_recorded_trace},
};
use serde_json::Value;

const LOGS: &str = include_str!("../../../../apps/indexer/tests/fixtures/solana-transactions.json");
const EVENTS: &str = include_str!("../../tests/fixtures/raydium-clmm-swaps.json");

fn archive() -> (Value, Value) {
    let traces: Value = serde_json::from_str(LOGS).unwrap();
    let inputs: Vec<_> = traces
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["variant"] == "clmm")
        .collect();
    let [trace] = inputs.as_slice() else {
        panic!("unexpected CLMM trace count");
    };
    let archive: Value = serde_json::from_str(EVENTS).unwrap();
    assert_eq!(archive["program"], Variant::Clmm.program().to_string());
    let events: Vec<_> = archive["swaps"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["signature"] == trace["signature"])
        .collect();
    let [event] = events.as_slice() else {
        panic!("expected exactly one separately retained event");
    };
    ((**trace).clone(), (**event).clone())
}

fn logs(trace: &Value) -> Vec<String> {
    serde_json::from_value(trace["logs"].clone()).unwrap()
}

#[test]
fn recorded_clmm_attribution_matches_separate_archive_without_slot_admission() {
    let (trace, expected) = archive();
    let slot = trace["slot"].as_u64().unwrap();
    assert_eq!(slot, 466_867_901);
    assert!(expected["slotBefore"].as_u64().unwrap() < slot);
    assert!(expected["slotAfter"].as_u64().unwrap() > slot);
    for absent in ["blockhash", "transactionIndex", "version"] {
        assert!(trace.get(absent).is_none());
    }

    let source_logs = logs(&trace);
    let decoded = inspect_recorded_trace(&source_logs, trace["failed"].as_bool().unwrap()).unwrap();
    let [found] = decoded.as_slice() else {
        panic!("expected one attributed CLMM event");
    };
    assert_eq!(found.full_log_index, 44);
    assert_eq!(
        source_logs[found.full_log_index].strip_prefix("Program data: "),
        expected["event"].as_str()
    );
    let SwapEvent::Clmm(event) = &found.event else {
        panic!("wrong event variant");
    };
    assert!(!event.zero_for_one);
    assert_eq!(
        event.amount1.to_string(),
        expected["amountIn"].as_str().unwrap()
    );
    assert_eq!(
        event.amount0.to_string(),
        expected["amountOut"].as_str().unwrap()
    );
    assert_eq!(
        event.tick,
        i32::try_from(expected["after"]["tickCurrent"].as_i64().unwrap()).unwrap()
    );
    assert_eq!(
        event.sqrt_price_x64.to_string(),
        expected["after"]["sqrtPriceX64"].as_str().unwrap()
    );
    assert_eq!(
        event.liquidity.to_string(),
        expected["after"]["liquidity"].as_str().unwrap()
    );
}

#[test]
fn complete_quiet_trace_is_not_missing_malformed_or_unknown_evidence() {
    let p = Variant::Clmm.program();
    let mut quiet = vec![
        format!("Program {p} invoke [1]"),
        "Program log: Program data:not runtime data".into(),
        format!("Program {p} success"),
    ];
    assert!(inspect_recorded_trace(&quiet, false).unwrap().is_empty());
    assert_eq!(
        inspect_recorded_trace(&[], false),
        Err(TraceError::Frame(FrameError::UnstableLogs))
    );
    quiet.pop();
    assert_eq!(
        inspect_recorded_trace(&quiet, false),
        Err(TraceError::Frame(FrameError::UnstableLogs))
    );

    let (trace, fixture) = archive();
    let wire = fixture["event"].as_str().unwrap();
    for line in [
        format!("Program data:{wire}"),
        format!("Program data:\t{wire}"),
        format!(" Program data: {wire}"),
    ] {
        let mut source = logs(&trace);
        source[44] = line;
        assert_eq!(
            inspect_recorded_trace(&source, false),
            Err(TraceError::Frame(FrameError::UnstableLogs))
        );
    }

    let mut unknown = STANDARD.decode(wire).unwrap();
    unknown[0] ^= 1;
    let mut source = logs(&trace);
    source[44] = format!("Program data: {}", STANDARD.encode(unknown));
    assert_eq!(
        inspect_recorded_trace(&source, false),
        Err(TraceError::UnsupportedEvent)
    );
}

#[test]
fn failed_child_cannot_leave_an_archive_event_in_successful_parent() {
    let (_, fixture) = archive();
    let p = Variant::Clmm.program();
    let outer = Variant::Cpmm.program();
    let source = [
        format!("Program {outer} invoke [1]"),
        format!("Program {p} invoke [2]"),
        format!("Program data: {}", fixture["event"].as_str().unwrap()),
        format!("Program {p} failed: custom program error: 0x1"),
        format!("Program {outer} success"),
    ];
    assert!(inspect_recorded_trace(&source, false).unwrap().is_empty());
}

#[test]
fn archived_swap_keeps_its_log_offset_but_cannot_supply_checkpoint_order() {
    use invictus_carbon_events::clmm_trace::{
        ArchiveAdmissionRefusal, inspect_archived_transaction,
    };

    let (trace, expected) = archive();
    let slot = trace["slot"].as_u64().unwrap();
    let signature = trace["signature"].as_str().unwrap();
    let logs = logs(&trace);
    let transaction =
        inspect_archived_transaction(slot, signature, &logs, trace["failed"].as_bool().unwrap())
            .unwrap();
    assert_eq!(transaction.reported_label(), (466_867_901, signature));
    let [event] = transaction.observed_events() else {
        panic!("expected the independently retained archive event");
    };
    assert_eq!(event.full_log_index, 44);
    assert_eq!(
        logs[44].strip_prefix("Program data: "),
        expected["event"].as_str()
    );
    assert!(expected["slotBefore"].as_u64().unwrap() < slot);
    assert!(expected["slotAfter"].as_u64().unwrap() > slot);
    assert_eq!(
        transaction.into_checkpoint_order(),
        Err(
            ArchiveAdmissionRefusal::MissingOrderedFinalizedSlotWitness {
                reported_slot: slot,
            }
        )
    );
}

#[test]
fn quiet_archive_does_not_close_a_slot_and_missing_trace_is_not_quiet() {
    use invictus_carbon_events::clmm_trace::{
        ArchiveAdmissionRefusal, ArchiveError, inspect_archived_transaction,
    };

    let (trace, _) = archive();
    let slot = trace["slot"].as_u64().unwrap();
    let signature = trace["signature"].as_str().unwrap();
    let p = Variant::Clmm.program();
    let quiet = [
        format!("Program {p} invoke [1]"),
        "Program log: observation-only synthetic trace".into(),
        format!("Program {p} success"),
    ];
    let transaction = inspect_archived_transaction(slot, signature, &quiet, false).unwrap();
    assert!(transaction.observed_events().is_empty());
    assert_eq!(
        transaction.into_checkpoint_order(),
        Err(
            ArchiveAdmissionRefusal::MissingOrderedFinalizedSlotWitness {
                reported_slot: slot,
            }
        )
    );
    assert_eq!(
        inspect_archived_transaction(slot, signature, &[], false),
        Err(ArchiveError::Trace(TraceError::Frame(
            FrameError::UnstableLogs
        )))
    );
    assert_eq!(
        inspect_archived_transaction(slot, signature, &quiet[..2], false),
        Err(ArchiveError::Trace(TraceError::Frame(
            FrameError::UnstableLogs
        )))
    );
    assert_eq!(
        inspect_archived_transaction(0, signature, &quiet, false),
        Err(ArchiveError::InvalidLabel)
    );
    assert_eq!(
        inspect_archived_transaction(slot, "not:signature", &quiet, false),
        Err(ArchiveError::InvalidLabel)
    );
}

#[test]
fn archive_signature_text_must_decode_to_the_solana_width() {
    use invictus_carbon_events::clmm_trace::{ArchiveError, inspect_archived_transaction};

    let (trace, _) = archive();
    let slot = trace["slot"].as_u64().unwrap();
    let signature = trace["signature"].as_str().unwrap();
    let source = logs(&trace);
    assert!(inspect_archived_transaction(slot, signature, &source, false).is_ok());

    // Both labels fit the textual bounds but decode to the wrong number of bytes.
    for label in ["2".repeat(64), "z".repeat(88)] {
        assert_eq!(
            inspect_archived_transaction(slot, &label, &source, false),
            Err(ArchiveError::InvalidLabel)
        );
    }
}

#[test]
fn malformed_data_marker_aliases_are_not_quiet_archive_coverage() {
    let (trace, event) = archive();
    let wire = event["event"].as_str().unwrap();
    let source = logs(&trace);
    let original = inspect_recorded_trace(&source, false).unwrap();
    assert_eq!(original.len(), 1);
    let position = original[0].full_log_index;

    let results = [
        format!("Program data : {wire}"),
        format!("Program\tdata: {wire}"),
        format!("Program  data\t: {wire}"),
    ]
    .map(|alias| {
        let mut changed = source.clone();
        changed[position] = alias;
        let inspected = inspect_recorded_trace(&changed, false);
        assert!(
            !matches!(&inspected, Ok(rows) if !rows.is_empty()),
            "noncanonical marker must never emit an event"
        );
        matches!(inspected, Err(TraceError::Frame(FrameError::UnstableLogs)))
    });
    assert_eq!(results, [true; 3], "a malformed marker must not look quiet");

    let p = Variant::Clmm.program();
    let application_log = [
        format!("Program {p} invoke [1]"),
        format!("Program log: Program data : {wire}"),
        format!("Program {p} success"),
    ];
    assert!(
        inspect_recorded_trace(&application_log, false)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn runtime_return_markers_must_belong_to_the_active_logged_invocation() {
    let (trace, _) = archive();
    let source = logs(&trace);
    assert_eq!(inspect_recorded_trace(&source, false).unwrap().len(), 1);
    let marker = source[9].strip_prefix("Program return: ").unwrap();
    let (emitter, bytes) = marker.split_once(' ').unwrap();
    let target = Variant::Clmm.program();
    assert_eq!(emitter, "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    assert_ne!(emitter, target.to_string());

    let mut relabelled = source.clone();
    relabelled[9] = format!("Program return: {target} {bytes}");
    let mut orphan = source.clone();
    orphan.push(source[9].clone());
    let results = [relabelled, orphan].map(|changed| {
        matches!(
            inspect_recorded_trace(&changed, false),
            Err(TraceError::Frame(FrameError::Attribution))
        )
    });
    assert_eq!(
        results, [true; 2],
        "mismatched or orphan return attribution"
    );

    let quiet = [
        format!("Program {target} invoke [1]"),
        format!("Program log: Program return: {emitter} {bytes}"),
        format!("Program {target} success"),
    ];
    assert!(inspect_recorded_trace(&quiet, false).unwrap().is_empty());
}
