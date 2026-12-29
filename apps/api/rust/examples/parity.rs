//! The public router over a throwaway test database, for the parity harness (`apps/api/tests/parity`). It takes any
//! database URL without TLS, so it is an example and never part of a deployed binary.
use std::{collections::HashMap, env, sync::Arc};

use invictus_api::public_v1::{Found, Session, Sessions, router};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::net::TcpListener;

/// The harness's sessions by token hash: the principal of a live one, empty text for one that ended.
struct Given(HashMap<String, String>);

impl Sessions for Given {
    fn find<'a>(&'a self, token_hash: &'a str) -> Found<'a> {
        let found = match self.0.get(token_hash).map(String::as_str) {
            None => Session::Unknown,
            Some("") => Session::Ended,
            Some(principal) => Session::Live(principal.to_owned()),
        };
        Box::pin(async { Ok(found) })
    }
}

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
    let sessions = env::var("PARITY_SESSIONS").expect("PARITY_SESSIONS");
    let sessions = serde_json::from_str(&sessions).expect("sessions by token hash");
    let router = router(pool, &origin, Some(Arc::new(Given(sessions))))
        .await
        .expect("the router");
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
    println!("{}", listener.local_addr().expect("an address"));
    axum::serve(listener, router)
        .await
        .expect("the parity server");
}
