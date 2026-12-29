use base64::{Engine as _, engine::general_purpose::STANDARD};
use invictus_chain_proof::solana_trace::{Raydium, TraceError, swaps, transaction_data};
use serde_json::Value;

fn archive() -> Vec<Value> {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../apps/indexer/tests/fixtures/solana-transactions.json"
    )))
    .unwrap()
}

fn logs(tx: &Value) -> Vec<String> {
    tx["logs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().into())
        .collect()
}

const OUTER: &str = "11111111111111111111111111111111";

#[test]
fn distinguishes_raydium_families_in_all_exact_retained_transactions() {
    let mut accepted = Vec::new();
    for tx in archive() {
        let logs = logs(&tx);
        let (app, expected) = match tx["variant"].as_str().unwrap() {
            "cpmm" => (
                Raydium::Cpmm,
                if tx["signature"].as_str().unwrap().starts_with("5ca") {
                    25
                } else {
                    15
                },
            ),
            "clmm" => (Raydium::Clmm, 44),
            _ => {
                for program in [Raydium::Cpmm, Raydium::Clmm] {
                    assert!(swaps(program, false, &logs).unwrap().is_empty());
                }
                continue;
            }
        };
        let actual = swaps(app, false, &logs).unwrap();
        assert_eq!(actual.len(), 1);
        assert_eq!((actual[0].program, actual[0].log_index), (app, expected));
        assert_eq!(
            actual[0].data,
            STANDARD
                .decode(logs[expected].strip_prefix("Program data: ").unwrap())
                .unwrap()
        );
        let wrong = match app {
            Raydium::Cpmm => Raydium::Clmm,
            Raydium::Clmm => Raydium::Cpmm,
        };
        assert!(swaps(wrong, false, &logs).unwrap().is_empty());
        accepted.push(expected);
    }
    assert_eq!(accepted, [25, 15, 44]);
}

#[test]
fn rolls_back_nested_events_but_keeps_the_next_committed_log_index() {
    let program = Raydium::Cpmm;
    let id = program.program();
    let txs = archive();
    let exact = logs(
        txs.iter()
            .find(|v| v["signature"].as_str().unwrap().starts_with("5ca"))
            .unwrap(),
    );
    let event = &exact[25];
    let trace = [
        format!("Program {OUTER} invoke [1]"),
        format!("Program {OUTER} invoke [2]"),
        format!("Program {id} invoke [3]"),
        event.into(),
        format!("Program {id} success"),
        format!("Program {OUTER} failed: nested caller rollback"),
        format!("Program {id} invoke [2]"),
        event.into(),
        format!("Program {id} success"),
        format!("Program {OUTER} success"),
    ];
    let accepted = swaps(program, false, &trace).unwrap();
    assert_eq!(
        accepted.iter().map(|x| x.log_index).collect::<Vec<_>>(),
        [7]
    );
    assert!(swaps(program, true, &trace).unwrap().is_empty());
    assert_eq!(
        transaction_data(&trace, id).unwrap(),
        [accepted[0].data.clone()]
    );
    let mut one = trace;
    one[4] = format!("Program {id} failed: target rollback");
    one[5] = format!("Program {OUTER} success");
    assert_eq!(swaps(program, false, &one).unwrap().len(), 1);
    assert_eq!(transaction_data(&one, id), Err(TraceError::Return(4)));
}

#[test]
fn refuses_forged_depth_returns_truncation_and_data() {
    let program = Raydium::Cpmm;
    let id = program.program();
    let opening = format!("Program {id} invoke [1]");
    let closing = format!("Program {id} success");
    for (trace, error) in [
        (
            vec![format!("Program {id} invoke [2]"), closing.clone()],
            TraceError::Invocation(0),
        ),
        (
            vec![opening.clone(), format!("Program {OUTER} success")],
            TraceError::Return(1),
        ),
        (
            vec![
                opening.clone(),
                format!("Program return: {OUTER} AAAA"),
                closing.clone(),
            ],
            TraceError::Return(1),
        ),
        (
            vec![opening.clone(), "Log truncated".into()],
            TraceError::Truncated,
        ),
        (vec![opening.clone()], TraceError::Truncated),
        (
            vec!["Program data: AAAA".into()],
            TraceError::UnexpectedData(0),
        ),
        (
            vec![opening.clone(), "Program data: !".into(), closing],
            TraceError::BadData(1),
        ),
        (
            vec![opening, format!("Program {id} failed: error")],
            TraceError::FailedRoot(1),
        ),
    ] {
        assert_eq!(swaps(program, false, &trace), Err(error));
    }
    assert_eq!(
        swaps(program, false, &vec![""; 4_097]),
        Err(TraceError::Budget)
    );
}

fn inner(tx: &Value) -> Vec<invictus_chain_proof::solana_trace::InnerInstruction<'_>> {
    use invictus_chain_proof::solana_trace::InnerInstruction;
    tx["inner"]
        .as_array()
        .unwrap()
        .iter()
        .map(|ix| InnerInstruction {
            program: ix["program"].as_str().unwrap(),
            data_base64: ix["data"].as_str().unwrap(),
        })
        .collect()
}

#[test]
fn binds_meteora_to_ordered_committed_self_invokes_in_the_archives() {
    use invictus_chain_proof::solana_trace::{Meteora, cpi_swaps};
    let mut accepted = Vec::new();
    for tx in archive() {
        let logs = logs(&tx);
        let inner = inner(&tx);
        let (app, index) = match tx["variant"].as_str().unwrap() {
            "dlmm" => (
                Meteora::Dlmm,
                if tx["signature"].as_str().unwrap().starts_with("Nh") {
                    32
                } else {
                    14
                },
            ),
            "damm" => (Meteora::DammV2, 32),
            _ => {
                for app in [Meteora::Dlmm, Meteora::DammV2] {
                    assert!(cpi_swaps(app, false, &logs, &inner).unwrap().is_empty());
                }
                continue;
            }
        };
        let rows = cpi_swaps(app, false, &logs, &inner).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].program, rows[0].log_index), (app, index));
        assert_eq!(
            rows[0].data,
            STANDARD
                .decode(inner[rows[0].inner_index].data_base64)
                .unwrap()[8..]
        );
        assert_eq!(inner[rows[0].inner_index].program, app.program());
        let wrong = match app {
            Meteora::Dlmm => Meteora::DammV2,
            Meteora::DammV2 => Meteora::Dlmm,
        };
        assert!(cpi_swaps(wrong, false, &logs, &inner).unwrap().is_empty());
        accepted.push(index);
    }
    assert_eq!(accepted, [32, 14, 32]);
}

#[test]
fn refuses_foreign_cpi_parent_wrong_order_and_incomplete_or_short_input() {
    use invictus_chain_proof::solana_trace::{InnerInstruction, Meteora, cpi_swaps};
    let txs = archive();
    let tx = txs
        .iter()
        .find(|v| v["signature"].as_str().unwrap().starts_with("Nh"))
        .unwrap();
    let tx_logs = logs(tx);
    let mut original = inner(tx);
    let row = cpi_swaps(Meteora::Dlmm, false, &tx_logs, &original)
        .unwrap()
        .pop()
        .unwrap();
    let id = row.program.program();
    let raw = original[row.inner_index].data_base64;
    let foreign = [
        format!("Program {OUTER} invoke [1]"),
        format!("Program {id} invoke [2]"),
        format!("Program {id} success"),
        format!("Program {OUTER} success"),
    ];
    let forged = [InnerInstruction {
        program: id,
        data_base64: raw,
    }];
    assert_eq!(
        cpi_swaps(row.program, false, &foreign, &forged),
        Err(TraceError::Caller(1))
    );
    assert_eq!(
        cpi_swaps(row.program, false, &tx_logs, &original[1..]),
        Err(TraceError::InnerCount)
    );
    original.swap(0, row.inner_index);
    assert_eq!(
        cpi_swaps(row.program, false, &tx_logs, &original),
        Err(TraceError::InnerOrder(0))
    );
    original.swap(0, row.inner_index);
    let mut decoded = STANDARD.decode(raw).unwrap();
    decoded.pop();
    let short = STANDARD.encode(decoded);
    original[row.inner_index].data_base64 = &short;
    assert_eq!(
        cpi_swaps(row.program, false, &tx_logs, &original),
        Err(TraceError::BadData(row.log_index))
    );
}

#[test]
fn discards_meteora_self_call_under_rolled_back_ancestor() {
    use invictus_chain_proof::solana_trace::{InnerInstruction, Meteora, cpi_swaps};
    let txs = archive();
    let tx = txs.iter().find(|v| v["variant"] == "damm").unwrap();
    let original = inner(tx);
    let row = cpi_swaps(Meteora::DammV2, false, &logs(tx), &original)
        .unwrap()
        .pop()
        .unwrap();
    let id = row.program.program();
    let trace = [
        format!("Program {OUTER} invoke [1]"),
        format!("Program {OUTER} invoke [2]"),
        format!("Program {id} invoke [3]"),
        format!("Program {id} invoke [4]"),
        format!("Program {id} success"),
        format!("Program {id} success"),
        format!("Program {OUTER} failed: caught failure in parent"),
        format!("Program {OUTER} success"),
    ];
    let inner = [
        InnerInstruction {
            program: OUTER,
            data_base64: "AA==",
        },
        InnerInstruction {
            program: id,
            data_base64: "AA==",
        },
        InnerInstruction {
            program: id,
            data_base64: original[row.inner_index].data_base64,
        },
    ];
    assert!(
        cpi_swaps(row.program, false, &trace, &inner)
            .unwrap()
            .is_empty()
    );
    assert!(
        cpi_swaps(row.program, true, &trace, &inner)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn preserves_plain_text_logs_and_rejects_wrong_swap_widths() {
    let txs = archive();
    let mut selected = logs(
        txs.iter()
            .find(|v| v["signature"].as_str().unwrap().starts_with("5ca"))
            .unwrap(),
    );
    selected.insert(24, "Program log: success is not a runtime marker".into());
    let out = swaps(Raydium::Cpmm, false, &selected).unwrap();
    assert_eq!(out.first().unwrap().log_index, 26);
    let mut data = out[0].data.clone();
    data.pop();
    selected[26] = format!("Program data: {}", STANDARD.encode(data));
    assert_eq!(
        swaps(Raydium::Cpmm, false, &selected),
        Err(TraceError::BadData(26))
    );
    let id = Raydium::Cpmm.program();
    let malformed = [
        format!("Program {id} invoke [+1]"),
        format!("Program {id} success"),
    ];
    assert_eq!(
        swaps(Raydium::Cpmm, false, &malformed),
        Err(TraceError::Invocation(0))
    );
}
