//! Sign-in admission inside one storage-selected owner transaction. This is not
//! user authentication, session creation, or authority to publish a credential.
use std::future::Future;

pub const WALLET_PAGE_SIZE: u16 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessMode {
    Open,
    InviteOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountStatus {
    Active,
    Suspended,
    Closed,
    Erased,
}

impl TryFrom<&str> for AccountStatus {
    type Error = StorageUnavailable;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        match value {
            "active" => Ok(Self::Active),
            "suspended" => Ok(Self::Suspended),
            "closed" => Ok(Self::Closed),
            "erased" => Ok(Self::Erased),
            _ => Err(StorageUnavailable),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccountFacts {
    pub status: AccountStatus,
    /// At least one suspension is open or upheld. A lifted decision does not block.
    pub blocking_suspension: bool,
}

/// A canonical database UUID in PostgreSQL's bytewise order, never a browser cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct WalletCursor([u8; 16]);

impl WalletCursor {
    pub const fn from_db_uuid(bytes: [u8; 16]) -> Self {
        Self(bytes)
    }

    pub const fn as_bytes(self) -> [u8; 16] {
        self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WalletPageRequest {
    /// Read principal and verified identity rules, including when no wallet exists.
    First,
    /// Subsequent pages only add the rules for their addresses.
    After(WalletCursor),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WalletPage {
    pub count: u16,
    pub last: Option<WalletCursor>,
    pub has_sanctioned_address: bool,
    pub has_allow_rule: bool,
    pub has_ban_rule: bool,
}

#[derive(Clone, Copy)]
pub struct InviteDigest([u8; 32]);

impl InviteDigest {
    pub const fn from_sha256(bytes: [u8; 32]) -> Self {
        Self(bytes)
    }

    pub const fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriorInvitation {
    None,
    UsedByThisOwner,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Redemption {
    NotRedeemed,
    RedeemedOnce,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StorageUnavailable;

/// Implement only on an authoritative owner-scoped write transaction, opened
/// from verified identity by the storage adapter. No method takes an owner or
/// identity argument. Store errors must not be converted to clean/empty facts.
pub trait AdmissionTransaction: Send {
    fn account(&mut self) -> impl Future<Output = Result<AccountFacts, StorageUnavailable>> + Send;

    /// Keyset SQL over all active wallets (including watch wallets), ordered by
    /// ID, exactly WALLET_PAGE_SIZE rows at most. Include sanctions and active
    /// access rules. First page includes principal/identity rules; later pages
    /// check that page's addresses. A partial query is an error, not a last page.
    fn screen_wallets(
        &mut self,
        request: WalletPageRequest,
    ) -> impl Future<Output = Result<WalletPage, StorageUnavailable>> + Send;

    /// Exactly one existing use by the transaction owner, regardless of that
    /// invitation's later expiry or revocation. Decode any impossible count as error.
    fn prior_invitation(
        &mut self,
    ) -> impl Future<Output = Result<PriorInvitation, StorageUnavailable>> + Send;

    /// An atomic conditional UPDATE of an unused, unrevoked and unexpired code
    /// in this same owner transaction. Return RedeemedOnce only for one row.
    fn redeem_invitation(
        &mut self,
        digest: &InviteDigest,
    ) -> impl Future<Output = Result<Redemption, StorageUnavailable>> + Send;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Basis {
    Open,
    AllowRule,
    PriorInvitation,
    InvitationRedeemed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    AccountUnavailable,
    InvitationRequired,
    StorageUnavailable,
}

impl From<StorageUnavailable> for Refusal {
    fn from(_: StorageUnavailable) -> Self {
        Self::StorageUnavailable
    }
}

/// Policy success borrows the original scoped transaction; it cannot be used
/// with a second owner scope and never represents a committed session.
///
/// ```compile_fail
/// use invictus_api::admission::{Admission, Basis};
/// let mut unverified = ();
/// let _ = Admission { transaction: &mut unverified, basis: Basis::Open };
/// ```
pub struct Admission<'a, T> {
    transaction: &'a mut T,
    basis: Basis,
}

impl<'a, T: AdmissionTransaction> Admission<'a, T> {
    pub const fn basis(&self) -> Basis {
        self.basis
    }

    pub fn into_scope(self) -> &'a mut T {
        self.transaction
    }
}

/// Caller still owns rollback for refusal, carried-cookie rotation, audit,
/// durable commit, and separate cache/response receipts. No side effect beyond
/// optional single invitation consumption inside the still-open transaction.
pub async fn admit<'a, T: AdmissionTransaction>(
    tx: &'a mut T,
    mode: AccessMode,
    invite: Option<&InviteDigest>,
) -> Result<Admission<'a, T>, Refusal> {
    let account = tx.account().await?;
    if account.status != AccountStatus::Active || account.blocking_suspension {
        return Err(Refusal::AccountUnavailable);
    }

    let mut after = WalletPageRequest::First;
    let mut allowed = false;
    loop {
        let page = tx.screen_wallets(after).await?;
        if page.count > WALLET_PAGE_SIZE || (page.count != 0) != page.last.is_some() {
            return Err(Refusal::StorageUnavailable);
        }
        if let (WalletPageRequest::After(previous), Some(last)) = (after, page.last) {
            if last <= previous {
                return Err(Refusal::StorageUnavailable);
            }
        }
        if page.count == 0
            && (page.has_sanctioned_address
                || matches!(after, WalletPageRequest::After(_))
                    && (page.has_allow_rule || page.has_ban_rule))
        {
            return Err(Refusal::StorageUnavailable);
        }
        if page.has_sanctioned_address || page.has_ban_rule {
            return Err(Refusal::AccountUnavailable);
        }
        allowed |= page.has_allow_rule;
        if page.count < WALLET_PAGE_SIZE {
            break;
        }
        after = WalletPageRequest::After(page.last.ok_or(Refusal::StorageUnavailable)?);
    }

    let basis = if mode == AccessMode::Open {
        Basis::Open
    } else if allowed {
        Basis::AllowRule
    } else if tx.prior_invitation().await? == PriorInvitation::UsedByThisOwner {
        Basis::PriorInvitation
    } else if let Some(code) = invite {
        if tx.redeem_invitation(code).await? != Redemption::RedeemedOnce {
            return Err(Refusal::InvitationRequired);
        }
        Basis::InvitationRedeemed
    } else {
        return Err(Refusal::InvitationRequired);
    };
    Ok(Admission {
        transaction: tx,
        basis,
    })
}
