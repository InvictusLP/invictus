mod health;
mod stage;

use invictus_chain_proof::rpc::Source;
use signal_hook::{
    consts::{SIGINT, SIGTERM},
    flag,
};
use std::{
    env,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn main() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    if args.first().is_some_and(|s| s == "inspect") && matches!(args.len(), 2 | 3) {
        return stage::inspect(&args[1], args.get(2).map(|v| v.parse()).transpose()?);
    }
    let [db, chain, witness, reader, start, address, topic] = args
        .try_into()
        .map_err(|_| "expected DB CHAIN_ID WITNESS_PORT READER_PORT FIRST_BLOCK ADDRESS TOPIC0")?;
    let stop = Arc::new(AtomicBool::new(false));
    for signal in [SIGINT, SIGTERM] {
        flag::register(signal, stop.clone())?;
    }
    let source = Source::new(
        chain.parse()?,
        witness.parse()?,
        reader.parse()?,
        address.parse()?,
        topic.parse()?,
    )?;
    let mut stage = stage::Stage::open(db, &source, start.parse()?)?;
    let health = health::serve(stop.clone())?;
    while !stop.load(Ordering::Acquire) {
        let lag = stage.poll(&source)?;
        health.success();
        eprintln!("verified shadow lag={lag}");
        std::thread::sleep(Duration::from_secs(1));
    }
    Ok(())
}
