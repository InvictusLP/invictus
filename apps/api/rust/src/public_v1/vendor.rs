//! What the wallet vendor alone can say of its own user. An account's word is never taken for any of it, and what the
//! vendor cannot be asked is refused.
use std::{future::Future, pin::Pin, sync::Arc};

use invictus_providers::http::{Client, Request};

pub type Told<'a, T, E = VendorAway> = Pin<Box<dyn Future<Output = Result<T, E>> + Send + 'a>>;

/// The vendor could not be asked, or answered something unreadable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VendorAway;

/// The body of a 200, else that there is none. What went wrong is not told apart, so no address or secret is.
pub(super) type Fetch = Box<dyn Fn(Request) -> Told<'static, Vec<u8>> + Send + Sync>;

pub(super) fn guarded() -> Fetch {
    let client = Arc::new(Client::new(32));
    Box::new(move |request| {
        let client = Arc::clone(&client);
        Box::pin(async move {
            let answer = client
                .guarded_fetch(request)
                .await
                .map_err(|_| VendorAway)?;
            (answer.status == 200)
                .then(|| answer.body.clone())
                .ok_or(VendorAway)
        })
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenRefusal {
    /// Not one of the vendor's for this app, or past its time.
    Invalid,
    /// The keys it is checked with could not be read.
    KeysAway,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Evm,
    Solana,
}

impl Family {
    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::Evm => "evm",
            Self::Solana => "solana",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VendorWallet {
    pub id: String,
    pub family: Family,
    pub address: String,
    /// The vendor itself says it made this key. Anything less is an import, which needs a step-up.
    pub is_created: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    Google,
    Wallet,
}

impl Provider {
    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Wallet => "wallet",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VendorLogin {
    pub provider: Provider,
    pub subject: String,
}

/// The wallets that belong to a user.
pub trait Wallets: Send + Sync {
    fn of<'a>(&'a self, user: &'a str) -> Told<'a, Vec<VendorWallet>>;
}

/// The logins a user has linked.
pub trait Logins: Send + Sync {
    fn of<'a>(&'a self, user: &'a str) -> Told<'a, Vec<VendorLogin>>;
}

/// Whose access token this is.
pub trait Tokens: Send + Sync {
    fn user<'a>(&'a self, token: &'a str) -> Told<'a, String, TokenRefusal>;
}

/// Each part is optional: the operations that need an absent one answer 503.
#[derive(Clone, Default)]
pub struct Vendor {
    pub wallets: Option<Arc<dyn Wallets>>,
    pub logins: Option<Arc<dyn Logins>>,
    pub tokens: Option<Arc<dyn Tokens>>,
}
