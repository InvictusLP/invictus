use std::{env, process::ExitCode};
const EVM: [&str; 6] = [
    "eip155:1",
    "eip155:56",
    "eip155:8453",
    "eip155:4663",
    "eip155:5042",
    "eip155:999",
];
const SOLANA: &str = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";

fn main() -> ExitCode {
    let raw = match env::var("INDEXER_CHAINS") {
        Ok(s) => s,
        Err(env::VarError::NotPresent) => EVM.join(","),
        Err(_) => {
            eprintln!("invalid INDEXER_CHAINS encoding");
            return ExitCode::FAILURE;
        }
    };
    let ids: Vec<_> = raw.split(',').map(str::trim).collect();
    if raw.len() > 1024 || ids.len() > 16 || ids.iter().any(|s| !EVM.contains(s) && *s != SOLANA) {
        eprintln!("INDEXER_CHAINS contains an unknown chain or exceeds its limits");
        return ExitCode::FAILURE;
    }
    for id in EVM
        .into_iter()
        .chain([SOLANA])
        .filter(|id| ids.contains(id))
    {
        let reason = match id {
            "eip155:8453" => {
                "Base interval verification alone does not establish a trusted live feed"
            }
            SOLANA => "no proven finalized swap and account ingestion connected",
            _ => "no proven canonical EVM block ingestion connected",
        };
        eprintln!("{id} refused: {reason}");
    }
    ExitCode::FAILURE
}
