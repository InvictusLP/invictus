use std::process::ExitCode;

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match invictus_api::public_v1::run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("invictus-api: {}", error.label());
            ExitCode::FAILURE
        }
    }
}
