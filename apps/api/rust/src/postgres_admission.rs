//! PostgreSQL owner admission for the native API. Nothing here mounts a route,
//! verifies an identity token, or commits an authenticated session.
use sqlx::{Postgres, Transaction};

use crate::admission::{
    AccessMode, AccountFacts, AccountStatus, AdmissionTransaction, Basis, InviteDigest,
    PriorInvitation, Redemption, Refusal, StorageUnavailable, WALLET_PAGE_SIZE, WalletCursor,
    WalletPage, WalletPageRequest, admit,
};

/// Future trusted issuer code must construct this in the same module, from the
/// DB-returned owner and staged session of a verified sign-in. No public or
/// crate-wide input constructor, no raw UUID/identity header import.
pub struct VerifiedOpenedSession {
    tx: Transaction<'static, Postgres>,
    principal: String,
    session: String,
}

struct SqlxAdmission {
    tx: Transaction<'static, Postgres>,
    principal: String,
}

pub struct AdmittedPostgres {
    scope: SqlxAdmission,
    basis: Basis,
}

impl AdmittedPostgres {
    pub const fn basis(&self) -> Basis {
        self.basis
    }

    /// Until audit, carried-cookie fencing and issuance are installed, there is
    /// deliberately no public commit, row/session export, or credential action.
    pub async fn rollback(self) -> Result<(), StorageUnavailable> {
        self.scope.tx.rollback().await.map_err(unavailable)
    }
}

fn unavailable(_: sqlx::Error) -> StorageUnavailable {
    StorageUnavailable
}

impl VerifiedOpenedSession {
    pub async fn evaluate(
        self,
        mode: AccessMode,
        invite: Option<&InviteDigest>,
    ) -> Result<AdmittedPostgres, Refusal> {
        SqlxAdmission::from_verified_open(self)
            .await?
            .evaluate(mode, invite)
            .await
    }
}

impl SqlxAdmission {
    async fn from_verified_open(open: VerifiedOpenedSession) -> Result<Self, StorageUnavailable> {
        let VerifiedOpenedSession {
            mut tx,
            principal,
            session,
        } = open;
        let valid: bool = sqlx::query_scalar(
            "SELECT current_user='api' AND session_user='api'
                AND current_setting('transaction_read_only')='off'
                AND current_setting('transaction_isolation') IN ('repeatable read','serializable')
                AND replace(current_setting('search_path'),' ','')='pg_catalog,pg_temp'
                AND nullif(current_setting('app.principal_id',true),'')=$1
                AND (SELECT count(*)=4 AND bool_and(relrowsecurity AND relforcerowsecurity
                                                     AND row_security_active(oid))
                     FROM pg_class
                     WHERE oid IN ('users.principals'::regclass,'users.sessions'::regclass,
                                   'wallet.wallets'::regclass,'compliance.suspensions'::regclass))
                AND EXISTS (SELECT 1 FROM users.sessions s JOIN users.principals p ON p.id=s.principal_id
                     WHERE s.id=$2::text::uuid AND p.id=$1::text::uuid AND p.privy_user_id IS NOT NULL
                       AND s.revoked_at IS NULL AND s.created_at=transaction_timestamp()
                       AND s.last_active_at=s.created_at)",
        )
        .bind(&principal).bind(&session).fetch_one(&mut *tx).await.map_err(unavailable)?;
        if !valid {
            return Err(StorageUnavailable);
        }
        Ok(Self { tx, principal })
    }

    async fn evaluate(
        mut self,
        mode: AccessMode,
        invite: Option<&InviteDigest>,
    ) -> Result<AdmittedPostgres, Refusal> {
        let basis = match admit(&mut self, mode, invite).await {
            Ok(result) => result.basis(),
            Err(upstream) => {
                self.tx.rollback().await.map_err(unavailable)?;
                return Err(upstream);
            }
        };
        Ok(AdmittedPostgres { scope: self, basis })
    }
}

type StoredWallet = (Vec<u8>, String, Vec<u8>, Option<String>, bool);

impl AdmissionTransaction for SqlxAdmission {
    async fn account(&mut self) -> Result<AccountFacts, StorageUnavailable> {
        let (status, blocking_suspension): (String, bool) = sqlx::query_as(
            "SELECT p.status, EXISTS(SELECT 1 FROM compliance.suspensions s
                    WHERE s.principal_id=p.id AND s.decision IS DISTINCT FROM 'lifted')
             FROM users.principals p WHERE p.id=$1::text::uuid",
        )
        .bind(&self.principal)
        .fetch_one(&mut *self.tx)
        .await
        .map_err(unavailable)?;
        Ok(AccountFacts {
            status: AccountStatus::try_from(status.as_str())?,
            blocking_suspension,
        })
    }

    async fn screen_wallets(
        &mut self,
        request: WalletPageRequest,
    ) -> Result<WalletPage, StorageUnavailable> {
        let after = match request {
            WalletPageRequest::First => None,
            WalletPageRequest::After(cursor) => Some(cursor.as_bytes()),
        };
        let rows: Vec<StoredWallet> = sqlx::query_as(
            "SELECT uuid_send(w.id), w.vm, w.address::bytea,
                    CASE WHEN w.vm='evm' THEN '0x'||encode(w.address,'hex') END,
                    s.address IS NOT NULL
             FROM wallet.wallets w
             LEFT JOIN compliance.sanctioned_addresses s ON s.vm=w.vm AND s.address=w.address
             WHERE w.principal_id=$1::text::uuid AND w.removed_at IS NULL
               AND ($2::bytea IS NULL OR w.id>encode($2::bytea,'hex')::uuid)
             ORDER BY w.id LIMIT $3",
        )
        .bind(&self.principal)
        .bind(after.as_ref().map(|value| value.as_slice()))
        .bind(i64::from(WALLET_PAGE_SIZE))
        .fetch_all(&mut *self.tx)
        .await
        .map_err(unavailable)?;

        let count = u16::try_from(rows.len()).map_err(|_| StorageUnavailable)?;
        let mut addresses = Vec::with_capacity(rows.len());
        let mut last = after.map(WalletCursor::from_db_uuid);
        let mut sanctioned = false;
        for (id, vm, bytes, hex, on_list) in rows {
            let id = WalletCursor::from_db_uuid(id.try_into().map_err(|_| StorageUnavailable)?);
            if last.is_some_and(|prev| prev >= id) {
                return Err(StorageUnavailable);
            }
            last = Some(id);
            sanctioned |= on_list;
            let address = match (vm.as_str(), bytes.len(), hex) {
                ("evm", 20, Some(hex)) if hex.len() == 42 && hex.starts_with("0x") => hex,
                ("svm", 32, None) => bs58::encode(bytes).into_string(),
                _ => return Err(StorageUnavailable),
            };
            addresses.push(address);
        }

        let last = if count == 0 { None } else { last };
        if sanctioned {
            return Ok(WalletPage {
                count,
                last,
                has_sanctioned_address: true,
                has_allow_rule: false,
                has_ban_rule: false,
            });
        }

        // No raw provider ID leaves the database. Only the SQL-witnessed current
        // owner's internally stored identity may participate on the first page.
        let effects: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT r.effect FROM users.access_rules r
             WHERE r.revoked_at IS NULL
               AND ((r.subject_kind='address' AND r.subject=ANY($2::text[]))
                 OR ($3 AND ((r.subject_kind='principal' AND r.subject=$1)
                   OR (r.subject_kind='identity' AND r.subject=(
                         SELECT p.privy_user_id FROM users.principals p WHERE p.id=$1::text::uuid)))))",
        )
        .bind(&self.principal).bind(addresses).bind(after.is_none())
        .fetch_all(&mut *self.tx).await.map_err(unavailable)?;

        let (mut allowed, mut banned) = (false, false);
        for effect in effects {
            match effect.as_str() {
                "allow" => allowed = true,
                "ban" => banned = true,
                _ => return Err(StorageUnavailable),
            }
        }
        Ok(WalletPage {
            count,
            last,
            has_sanctioned_address: sanctioned,
            has_allow_rule: allowed,
            has_ban_rule: banned,
        })
    }

    async fn prior_invitation(&mut self) -> Result<PriorInvitation, StorageUnavailable> {
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM users.invitations WHERE used_by=$1::text::uuid",
        )
        .bind(&self.principal)
        .fetch_one(&mut *self.tx)
        .await
        .map_err(unavailable)?;
        match count {
            0 => Ok(PriorInvitation::None),
            1 => Ok(PriorInvitation::UsedByThisOwner),
            _ => Err(StorageUnavailable),
        }
    }

    async fn redeem_invitation(
        &mut self,
        digest: &InviteDigest,
    ) -> Result<Redemption, StorageUnavailable> {
        let receipt: Vec<bool> = sqlx::query_scalar(
            "UPDATE users.invitations SET used_by=$1::text::uuid, used_at=now()
             WHERE code_hash=$2 AND used_by IS NULL AND revoked_at IS NULL
               AND (expires_at IS NULL OR expires_at>now())
             RETURNING used_by=$1::text::uuid AND used_at=transaction_timestamp()",
        )
        .bind(&self.principal)
        .bind(digest.as_bytes().as_slice())
        .fetch_all(&mut *self.tx)
        .await
        .map_err(unavailable)?;
        match receipt.as_slice() {
            [] => Ok(Redemption::NotRedeemed),
            [true] => Ok(Redemption::RedeemedOnce),
            _ => Err(StorageUnavailable),
        }
    }
}

#[cfg(test)]
mod fixture;

#[cfg(feature = "sign-in-staging")]
pub mod sign_in;
