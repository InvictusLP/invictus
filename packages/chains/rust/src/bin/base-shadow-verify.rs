use std::io::{self, Read};

use invictus_chain_proof::packet::{Packet, verify};

fn read_packet() -> Result<Packet, String> {
    let mut args = std::env::args().skip(1);
    let limit = args
        .next()
        .and_then(|arg| arg.parse::<u64>().ok())
        .filter(|limit| *limit > 0)
        .and_then(|limit| limit.checked_add(1))
        .ok_or("expected a positive packet byte limit")?;
    if args.next().is_some() {
        return Err("expected only the packet byte limit".into());
    }
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(limit)
        .read_to_end(&mut bytes)
        .map_err(|_| "cannot read proof packet")?;
    if u64::try_from(bytes.len()).map_or(true, |size| size >= limit) {
        return Err("proof packet exceeds the byte limit".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "invalid proof packet".into())
}

fn main() -> std::process::ExitCode {
    match read_packet().and_then(|packet| verify(&packet)) {
        Ok(ack) => {
            println!("{ack}");
            std::process::ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            std::process::ExitCode::FAILURE
        }
    }
}
