//! Explicit local launcher for process-liveness verification, not the Telegram service.

use std::{
    env,
    net::{Ipv4Addr, SocketAddrV4},
    process::ExitCode,
};

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let flag = args.next();
    let port = args
        .next()
        .and_then(|arg| arg.to_str()?.parse::<u16>().ok());
    let Some(port) = port
        .filter(|_| flag.as_deref() == Some("--liveness-only".as_ref()) && args.next().is_none())
    else {
        eprintln!("usage: invictus-telegram-liveness --liveness-only <port>");
        return ExitCode::from(2);
    };

    let Ok(listener) =
        tokio::net::TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port)).await
    else {
        eprintln!("telegram liveness listener unavailable");
        return ExitCode::FAILURE;
    };
    let Ok(address) = listener.local_addr() else {
        eprintln!("telegram liveness address unavailable");
        return ExitCode::FAILURE;
    };
    println!("telegram liveness only: {address}");
    if axum::serve(
        listener,
        invictus_telegram::with_liveness(axum::Router::new()),
    )
    .await
    .is_err()
    {
        eprintln!("telegram liveness server stopped");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
