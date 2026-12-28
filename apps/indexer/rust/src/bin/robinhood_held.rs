use std::process::ExitCode;

use invictus_indexer::robinhood_held::run;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(report) => {
            println!("{report}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("invictus-robinhood-held: {error}");
            ExitCode::from(error.status())
        }
    }
}
