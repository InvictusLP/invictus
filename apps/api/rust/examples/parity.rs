//! The public router over a throwaway test database, for the parity harness (`apps/api/tests/parity`). It takes any
//! database URL without TLS, so it is an example and never part of a deployed binary.
use std::{
    env,
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use aws_lc_rs::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use axum::{
    extract::{ConnectInfo, Request},
    middleware::{Next, from_fn},
};
use invictus_api::internal::{self, TelegramKeys};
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

/// Synthetic test keys shared with the TypeScript parity server.
struct Fixture;
fn cipher() -> Option<LessSafeKey> {
    Some(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, &[0x22; 32]).ok()?,
    ))
}
impl TelegramKeys for Fixture {
    fn subject(&self, user: &str) -> String {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[0x11; 32]);
        hmac::sign(&key, format!("telegram:{user}").as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }
    fn seal(&self, chat: &str, subject: &str) -> Option<Vec<u8>> {
        let mut iv = [0; 12];
        SystemRandom::new().fill(&mut iv).ok()?;
        let mut body = chat.as_bytes().to_vec();
        cipher()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(iv),
                Aad::from(subject.as_bytes()),
                &mut body,
            )
            .ok()?;
        Some([iv.as_slice(), &body].concat())
    }
    fn open(&self, sealed: &[u8], subject: &str) -> Option<String> {
        let (iv, body) = sealed.split_at_checked(12)?;
        let mut bytes = body.to_vec();
        let plain = cipher()?
            .open_in_place(
                Nonce::try_assume_unique_for_key(iv).ok()?,
                Aad::from(subject.as_bytes()),
                &mut bytes,
            )
            .ok()?;
        String::from_utf8(plain.to_vec()).ok()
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
    let router = match env::var("PARITY_LISTENER").as_deref() {
        Ok("internal") => {
            internal::router(&origin, accounts, &"x".repeat(32), Some(Arc::new(Fixture))).await
        }
        Ok("unconfigured") => internal::router(&origin, accounts, &"x".repeat(32), None).await,
        _ => router(pool, &origin, Some(accounts)).await,
    }
    .expect("the router")
    .layer(from_fn(client));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("a port");
    println!("{}", listener.local_addr().expect("an address"));
    let service = router.into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, service)
        .await
        .expect("the parity server");
}
