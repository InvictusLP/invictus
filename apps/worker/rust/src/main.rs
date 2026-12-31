#![forbid(unsafe_code)]

use invictus_worker::{intake::DrainCancellation, runner};
use std::process::ExitCode;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match runner::run(&DrainCancellation::new()).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("invictus-worker: {error}");
            ExitCode::FAILURE
        }
    }
}
