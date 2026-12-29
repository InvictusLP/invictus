//! The public router over a throwaway test database, for the parity harness (`apps/api/tests/parity`). It takes any
//! database URL without TLS, so it is an example and never part of a deployed binary.
use std::{
    collections::HashMap,
    env,
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use axum::{
    extract::{ConnectInfo, Request},
    middleware::{Next, from_fn},
};
use invictus_api::public_v1::{
    Accounts, Client, Done, Family, Found, Logins, Provider, Session, Sessions, TokenRefusal,
    Tokens, Told, Vendor, VendorAway, VendorLogin, VendorWallet, Wallets, router,
};
use serde_json::Value;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::net::TcpListener;

/// The harness's sessions by token hash: the principal of a live one, empty text for one that ended.
struct Given(Mutex<HashMap<String, String>>);

impl Sessions for Given {
    fn find<'a>(&'a self, token_hash: &'a str) -> Found<'a> {
        let found = match self.0.lock().unwrap().get(token_hash).map(String::as_str) {
            None => Session::Unknown,
            Some("") => Session::Ended,
            Some(principal) => Session::Live(principal.to_owned()),
        };
        Box::pin(async { Ok(found) })
    }

    fn end<'a>(&'a self, token_hashes: &'a [String], _: i64) -> Done<'a> {
        let mut sessions = self.0.lock().unwrap();
        for hash in token_hashes {
            sessions.insert(hash.clone(), String::new());
        }
        Box::pin(async { Ok(()) })
    }
}

/// What the harness says the vendor holds: lists by user, under `wallets` and `logins`. A token is its user's id.
struct Stated(Value);

impl Stated {
    fn rows(&self, what: &str, user: &str) -> Option<&Vec<Value>> {
        self.0[what][user].as_array()
    }
}

fn text(row: &Value, name: &str) -> String {
    row[name].as_str().expect("text").to_owned()
}

impl Wallets for Stated {
    fn of<'a>(&'a self, user: &'a str) -> Told<'a, Vec<VendorWallet>> {
        let rows = self.rows("wallets", user).into_iter().flatten();
        let wallets = rows.map(|row| VendorWallet {
            id: text(row, "id"),
            family: if row["family"] == "evm" {
                Family::Evm
            } else {
                Family::Solana
            },
            address: text(row, "address"),
            is_created: row["origin"] == "created",
        });
        let wallets = wallets.collect();
        Box::pin(async { Ok(wallets) })
    }
}

impl Logins for Stated {
    fn of<'a>(&'a self, user: &'a str) -> Told<'a, Vec<VendorLogin>> {
        let logins = self.rows("logins", user).map(|rows| {
            let logins = rows.iter().map(|row| VendorLogin {
                provider: if row["provider"] == "google" {
                    Provider::Google
                } else {
                    Provider::Wallet
                },
                subject: text(row, "subject"),
            });
            logins.collect()
        });
        Box::pin(async { logins.ok_or(VendorAway) })
    }
}

impl Tokens for Stated {
    fn user<'a>(&'a self, token: &'a str) -> Told<'a, String, TokenRefusal> {
        let user = match token {
            "bad" => Err(TokenRefusal::Invalid),
            "no-keys" => Err(TokenRefusal::KeysAway),
            user => Ok(user.to_owned()),
        };
        Box::pin(async { user })
    }
}

fn vendor() -> Vendor {
    let Ok(stated) = env::var("PARITY_VENDOR") else {
        return Vendor::default();
    };
    let stated = Arc::new(Stated(
        serde_json::from_str(&stated).expect("what the vendor holds"),
    ));
    Vendor {
        wallets: Some(stated.clone()),
        logins: Some(stated.clone()),
        tokens: Some(stated),
    }
}

/// No proxy is in front of this server, so the socket's peer is the client.
async fn client(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
    next: Next,
) -> axum::response::Response {
    request.extensions_mut().insert(Client(peer.ip()));
    next.run(request).await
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
    let accounts = Accounts {
        sessions: Arc::new(Given(Mutex::new(sessions))),
        writer: pool.clone(),
        vendor: vendor(),
    };
    let router = router(pool, &origin, Some(accounts))
        .await
        .expect("the router")
        .layer(from_fn(client));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
    println!("{}", listener.local_addr().expect("an address"));
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, service)
        .await
        .expect("the parity server");
}
