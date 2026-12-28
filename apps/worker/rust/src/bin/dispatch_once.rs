use std::process::ExitCode;

use invictus_rust_worker::dispatch;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match dispatch::run().await {
        Ok(report) => {
            println!("{report}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("invictus-dispatch-once: {error}");
            ExitCode::from(error.status())
        }
    }
}
