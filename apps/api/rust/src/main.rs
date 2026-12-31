use std::{env, process::ExitCode};

use invictus_api::public_v1::{is_ready, run};

/// Serves, or with `check` says by its exit code whether the process serving here is ready.
#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut arguments = env::args().skip(1);
    match (arguments.next().as_deref(), arguments.next()) {
        (None, _) => {}
        (Some("check"), None) if is_ready() => return ExitCode::SUCCESS,
        _ => return ExitCode::FAILURE,
    }
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("invictus-api: {}", error.label());
            ExitCode::FAILURE
        }
    }
}
