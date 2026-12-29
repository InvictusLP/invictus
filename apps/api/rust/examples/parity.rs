//! The public router over a throwaway test database, for the parity harness (`apps/api/tests/parity`). It takes any
//! database URL without TLS, so it is an example and never part of a deployed binary.
use std::env;

use invictus_api::public_v1::{Settings, router};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::net::TcpListener;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let url = env::var("PARITY_DATABASE_URL").expect("PARITY_DATABASE_URL");
    let origin = env::var("PARITY_WEB_ORIGIN").expect("PARITY_WEB_ORIGIN");
    let options: PgConnectOptions = url.parse().expect("a Postgres URL");
    let pool = PgPoolOptions::new()
        .max_connections(4)
        // The role is a startup parameter, so a missing grant fails here as it would in production.
        .connect_with(options.options([("role", "api")]))
        .await
        .expect("the test database");
    let settings = Settings::default()
        .with_web_origin(&origin)
        .expect("a web origin");
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
    println!("{}", listener.local_addr().expect("an address"));
    axum::serve(listener, router(pool, settings))
        .await
        .expect("the parity server");
}
