//! The public router over a throwaway test database, for the parity harness (`apps/api/tests/parity`). It takes any
//! database URL without TLS, so it is an example and never part of a deployed binary.
use std::{
    env,
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use axum::{
    extract::{ConnectInfo, Request},
    middleware::{Next, from_fn},
};
use invictus_api::public_v1::{
    Accounts, Challenges, Client, Family, Logins, Provider, TokenRefusal, Tokens, Told, Vendor,
    VendorAway, VendorLogin, VendorWallet, Wallets, router,
};
use serde_json::Value;
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use tokio::net::TcpListener;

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

impl Challenges for Stated {
    fn passed<'a>(&'a self, token: &'a str, _: IpAddr) -> Told<'a, bool> {
        let passed = match token {
            "unchecked" => Err(VendorAway),
            token => Ok(token != "robot"),
        };
        Box::pin(async move { passed })
    }
}

fn accounts(writer: PgPool) -> Accounts {
    let stated = env::var("PARITY_VENDOR").ok().map(|stated| {
        let stated = serde_json::from_str(&stated).expect("what the vendor holds");
        Arc::new(Stated(stated))
    });
    Accounts {
        writer,
        vendor: Vendor {
            wallets: stated.clone().map(|stated| stated as _),
            logins: stated.clone().map(|stated| stated as _),
            tokens: stated.clone().map(|stated| stated as _),
        },
        challenges: stated.map(|stated| stated as _),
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
    let accounts = accounts(pool.clone());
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
