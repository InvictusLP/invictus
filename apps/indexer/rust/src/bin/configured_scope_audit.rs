use serde::Deserialize;
use std::{collections::BTreeSet, env, process::ExitCode};

const BASELINE: &str = include_str!("../../tests/fixtures/configured_scope_e2fc5a8.json");
const COMMIT: &str = "e2fc5a8f843ef96d4c6d23f8834be06308391fcb";

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(deny_unknown_fields)]
struct Cell {
    chain: String,
    protocol: String,
    variant: String,
}

#[derive(Deserialize)]
struct Snapshot {
    schema_version: u8,
    fixture_kind: String,
    source_commit: String,
    target_cells: Vec<Cell>,
    configured_evm_cells: Vec<Cell>,
    solana_wired_cells: Vec<Cell>,
}

#[derive(Debug)]
struct Report {
    configured: usize,
    target: usize,
    missing: Vec<Cell>,
    unexpected: Vec<Cell>,
}

impl Report {
    fn complete(&self) -> bool {
        self.missing.is_empty() && self.unexpected.is_empty()
    }
}

fn explicit_selection<'a>(
    args: &'a [String],
    targets: &BTreeSet<Cell>,
) -> Result<BTreeSet<&'a str>, &'static str> {
    let [flag, csv] = args else {
        return Err("Specify --chains with the exact, comma-separated selection");
    };
    if flag != "--chains" || csv.is_empty() || csv.len() > 1024 {
        return Err("Specify --chains with the exact, comma-separated selection");
    }
    let known: BTreeSet<&str> = targets.iter().map(|cell| cell.chain.as_str()).collect();
    let mut chosen = BTreeSet::new();
    for id in csv.split(',').map(str::trim) {
        if !known.contains(id) || !chosen.insert(id) {
            return Err("Every explicitly selected chain must be supported and distinct");
        }
    }
    Ok(chosen)
}

fn cell_set(rows: Vec<Cell>, family: Option<&str>) -> Result<BTreeSet<Cell>, &'static str> {
    let mut set = BTreeSet::new();
    let slug = |s: &str| {
        !s.is_empty()
            && s.len() <= 32
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    for row in rows {
        let Some((namespace, reference)) = row.chain.split_once(':') else {
            return Err("Malformed chain in pinned coverage snapshot");
        };
        if !matches!(namespace, "eip155" | "solana")
            || family.is_some_and(|wanted| wanted != namespace)
            || reference.is_empty()
            || reference.len() > 32
            || !reference.bytes().all(|b| b.is_ascii_alphanumeric())
            || (namespace == "eip155" && !reference.bytes().all(|b| b.is_ascii_digit()))
            || !slug(&row.protocol)
            || !slug(&row.variant)
            || !set.insert(row)
        {
            return Err("Malformed or duplicate cell in pinned coverage snapshot");
        }
    }
    Ok(set)
}

fn audit(snapshot: Snapshot, args: &[String]) -> Result<Report, &'static str> {
    if snapshot.schema_version != 1
        || snapshot.fixture_kind != "configured_indexer_scope_only"
        || snapshot.source_commit != COMMIT
        || snapshot.target_cells.is_empty()
    {
        return Err("Wrong coverage snapshot version, kind, or revision");
    }
    let targets = cell_set(snapshot.target_cells, None)?;
    let selected = explicit_selection(args, &targets)?;
    let configured: BTreeSet<Cell> = cell_set(snapshot.configured_evm_cells, Some("eip155"))?
        .into_iter()
        .chain(cell_set(snapshot.solana_wired_cells, Some("solana"))?)
        .filter(|cell| selected.contains(cell.chain.as_str()))
        .collect();
    Ok(Report {
        configured: configured.intersection(&targets).count(),
        target: targets.len(),
        missing: targets.difference(&configured).cloned().collect(),
        unexpected: configured.difference(&targets).cloned().collect(),
    })
}

fn run() -> Result<bool, &'static str> {
    let args: Vec<String> = env::args().skip(1).collect();
    let snapshot =
        serde_json::from_str(BASELINE).map_err(|_| "Unreadable pinned coverage snapshot")?;
    let report = audit(snapshot, &args)?;
    println!(
        "Static configured scope at {COMMIT}: {}/{}. Not runtime evidence.",
        report.configured, report.target
    );
    for cell in &report.missing {
        println!("Missing: {} {}/{}", cell.chain, cell.protocol, cell.variant);
    }
    for cell in &report.unexpected {
        println!(
            "Unexpected: {} {}/{}",
            cell.chain, cell.protocol, cell.variant
        );
    }
    Ok(report.complete())
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(reason) => {
            eprintln!("{reason}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EVM: &str = "eip155:1,eip155:56,eip155:8453,eip155:4663,eip155:5042,eip155:999";
    const SOLANA: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

    fn all() -> [String; 2] {
        ["--chains".into(), format!("{EVM},{SOLANA}")]
    }
    fn baseline() -> Snapshot {
        serde_json::from_str(BASELINE).unwrap()
    }

    #[test]
    fn explicit_six_and_seven_are_still_incomplete() {
        let six = audit(baseline(), &["--chains".into(), EVM.into()]).unwrap();
        assert_eq!((six.configured, six.target, six.missing.len()), (29, 35, 6));
        let seven = audit(baseline(), &all()).unwrap();
        assert_eq!(
            (seven.configured, seven.target, seven.missing.len()),
            (33, 35, 2)
        );
        assert_eq!(
            seven
                .missing
                .iter()
                .map(|c| (c.chain.as_str(), c.protocol.as_str(), c.variant.as_str()))
                .collect::<Vec<_>>(),
            [
                ("eip155:8453", "pancake", "infinity-bin"),
                ("eip155:999", "uniswap", "v4")
            ]
        );
        assert!(!six.complete() && !seven.complete());
    }

    #[test]
    fn refuses_implicit_unknown_empty_and_repeated_selection() {
        assert!(audit(baseline(), &[]).is_err());
        for invalid in ["", "eip155:9999", "eip155:1,eip155:1", "eip155:1,"] {
            assert!(audit(baseline(), &["--chains".into(), invalid.into()]).is_err());
        }
    }

    #[test]
    fn positive_synthetic_control_is_not_a_duplicate_or_unknown_replacement() {
        let mut complete = baseline();
        complete.configured_evm_cells = complete
            .target_cells
            .iter()
            .filter(|c| c.chain.starts_with("eip155:"))
            .cloned()
            .collect();
        assert!(audit(complete, &all()).unwrap().complete());

        let mut repeated = baseline();
        repeated
            .configured_evm_cells
            .push(repeated.configured_evm_cells[0].clone());
        assert!(audit(repeated, &all()).is_err());

        let mut unexpected = baseline();
        let mut extra = unexpected.configured_evm_cells[0].clone();
        extra.variant = "not-in-target".into();
        unexpected.configured_evm_cells.push(extra);
        let report = audit(unexpected, &all()).unwrap();
        assert_eq!((report.configured, report.unexpected.len()), (33, 1));
        assert!(!report.complete());
    }

    #[test]
    fn rejects_an_alternate_source_revision() {
        let mut wrong = baseline();
        wrong.source_commit = "unknown".into();
        assert!(audit(wrong, &all()).is_err());
    }
}
