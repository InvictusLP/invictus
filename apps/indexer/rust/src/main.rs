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
    let result = runtime.block_on(process::run(|k| std::env::var(k).ok(), None, clock, stop));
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
