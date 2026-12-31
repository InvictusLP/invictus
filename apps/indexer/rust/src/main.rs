use invictus_indexer::process::{self, Clock};
use signal_hook::{
    consts::{SIGINT, SIGTERM},
    flag,
};
use std::{
    collections::hash_map::RandomState,
    hash::BuildHasher,
    sync::{Arc, atomic::AtomicBool},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

fn start() -> Result<(), &'static str> {
    let stop = Arc::new(AtomicBool::new(false));
    for signal in [SIGINT, SIGTERM] {
        flag::register(signal, stop.clone()).map_err(|_| "signal registration failed")?;
    }
    let start = Instant::now();
    let epoch = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "invalid clock")?
        .as_millis();
    let clock = Clock {
        now: Arc::new(move || (epoch + start.elapsed().as_millis()) as u64),
        draw: Arc::new(|| f64::from(RandomState::new().hash_one(0u8) as u32) / 4294967296.0),
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "runtime unavailable")?;
    let mut args = std::env::args_os().skip(1);
    let get = |k: &str| std::env::var(k).ok();
    let result = match args.next() {
        None => runtime.block_on(process::run(get, None, clock, stop)),
        Some(cmd) if cmd == "seed" && args.next().is_none() => runtime.block_on(process::seed(get)),
        _ => Err("usage: invictus-indexer [seed]"),
    };
    runtime.shutdown_background();
    result
}
fn main() -> std::process::ExitCode {
    std::panic::set_hook(Box::new(|_| eprintln!("indexer task panicked")));
    match start() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("indexer stopped: {reason}");
            std::process::ExitCode::FAILURE
        }
    }
}
