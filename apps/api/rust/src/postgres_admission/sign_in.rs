//! Held production source for verified fresh sign-in staging. No HTTP, keyset
//! acquisition, siteverify transport, cookie generation, audit or commit.
use crate::access_token as privy;
use crate::{
    admission::{AccessMode, InviteDigest, Refusal},
    postgres_admission::{AdmittedPostgres, VerifiedOpenedSession},
};
use sqlx::{PgPool, Postgres, Transaction};
use std::time::Instant;

pub mod challenge;

pub use challenge::AcceptedChallenge;

/// Trusted construction belongs to the future pinned Privy HTTPS/JWKS adapter.
/// There is intentionally no raw keyset constructor exposed by this crate.
pub struct TrustedPrivyVerifier(privy::PrivyVerifier);

/// Bytes and time from a future fixed-origin, guarded HTTPS acquisition.
/// This has no constructor from request bytes, a JWT header, or local config.
pub struct ConfirmedPrivyKeys {
    jwks: Vec<u8>,
    audience: String,
    obtained_at: Instant,
}

/// This is proof, not application identity material extracted from a request.
pub struct VerifiedSignIn {
    identity: privy::VerifiedSubject,
    challenge_deadline: Instant,
}

/// A digest created by the future server-owned cookie generator, not a browser
/// credential or owner selection. No public byte constructor at this boundary.
pub struct FreshSessionDraft {
    digest: [u8; 32],
    device: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignInRefusal {
    ChallengeExpired,
    IdentityInvalid,
    Unavailable,
    Account(Refusal),
}

fn identity_error(error: privy::Refusal) -> SignInRefusal {
    match error {
        privy::Refusal::Invalid | privy::Refusal::Expired | privy::Refusal::UnknownKey => {
            SignInRefusal::IdentityInvalid
        }
        privy::Refusal::KeysUnavailable => SignInRefusal::Unavailable,
    }
}

impl TrustedPrivyVerifier {
    pub fn install(keys: ConfirmedPrivyKeys) -> Result<Self, SignInRefusal> {
        privy::PrivyVerifier::from_confirmed(
            &keys.audience,
            privy::ConfirmedKeyset {
                bytes: &keys.jwks,
                obtained_at: keys.obtained_at,
            },
        )
        .map(Self)
        .map_err(identity_error)
    }

    /// A successful challenge capability is moved in, not borrowed/cloned. The
    /// token is checked independently under the pinned JOSE issuer/audience/keyset.
    pub fn verify_after_challenge(
        &self,
        challenge: AcceptedChallenge,
        token: &str,
    ) -> Result<VerifiedSignIn, SignInRefusal> {
        let deadline = challenge.consume_deadline();
        if Instant::now() >= deadline {
            return Err(SignInRefusal::ChallengeExpired);
        }
        let identity = self.0.verify(token).map_err(identity_error)?;
        let verified = VerifiedSignIn {
            identity,
            challenge_deadline: deadline,
        };
        verified.check_fresh()?;
        Ok(verified)
    }
}

impl VerifiedSignIn {
    fn check_fresh(&self) -> Result<(), SignInRefusal> {
        if Instant::now() >= self.challenge_deadline {
            return Err(SignInRefusal::ChallengeExpired);
        }
        check_identity_age(&self.identity)
    }
}

fn check_identity_age(identity: &privy::VerifiedSubject) -> Result<(), SignInRefusal> {
    if privy::wall_now().map_err(identity_error)? >= identity.expires_at() {
        return Err(SignInRefusal::IdentityInvalid);
    }
    Ok(())
}

fn db_unavailable(_: sqlx::Error) -> SignInRefusal {
    SignInRefusal::Unavailable
}

async fn scope_guard(tx: &mut Transaction<'_, Postgres>) -> Result<(), SignInRefusal> {
    let eligible: Option<bool> = sqlx::query_scalar(
        "SELECT current_user='api' AND session_user='api'
             AND NOT r.rolsuper AND NOT r.rolbypassrls
             AND current_setting('transaction_read_only')='off'
             AND current_setting('transaction_isolation')='serializable'
             AND nullif(current_setting('app.principal_id',true),'') IS NULL
             AND (SELECT count(*)=2 AND bool_and(relrowsecurity AND relforcerowsecurity
                                                AND row_security_active(oid))
                  FROM pg_class WHERE oid IN ('users.principals'::regclass,'users.sessions'::regclass))
             AND p.prosecdef AND pg_get_userbyid(p.proowner)='migrator'
             AND p.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']::text[]
             AND has_function_privilege(current_user,p.oid,'EXECUTE')
         FROM pg_roles r
         JOIN pg_proc p ON p.oid='users.open_session(text,bytea,text,text)'::regprocedure
         WHERE r.rolname=current_user",
    ).fetch_optional(&mut **tx).await.map_err(db_unavailable)?;
    if eligible != Some(true) {
        return Err(SignInRefusal::Unavailable);
    }
    Ok(())
}

/// Only this module may stage an admitted proof in the 0017 write transaction.
/// The private lower seam is also tested using a genuinely signed local specimen,
/// without manufacturing a siteverify receipt or mounting any runtime endpoint.
async fn open_identity(
    pool: &PgPool,
    identity: &privy::VerifiedSubject,
    draft: FreshSessionDraft,
) -> Result<VerifiedOpenedSession, SignInRefusal> {
    check_identity_age(identity)?;
    if draft.device.encode_utf16().count() > 120 {
        return Err(SignInRefusal::Unavailable);
    }
    let mut tx = pool.begin().await.map_err(db_unavailable)?;
    sqlx::raw_sql(
        "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE READ WRITE;
        SET LOCAL search_path=pg_catalog,pg_temp;
        SET LOCAL statement_timeout='1000ms'; SET LOCAL lock_timeout='400ms';
        SET LOCAL idle_in_transaction_session_timeout='2500ms';",
    )
    .execute(&mut *tx)
    .await
    .map_err(db_unavailable)?;
    scope_guard(&mut tx).await?;
    let (principal, session): (String, String) = sqlx::query_as(
        "SELECT principal_id::text,session_id::text FROM users.open_session($1,$2,$3,NULL)",
    )
    .bind(identity.subject())
    .bind(draft.digest.as_slice())
    .bind(draft.device)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_unavailable)?;

    // The 0017 definer selects and scopes the verified subject, not a
    // request-provided owner. Check its returned identity before policy reads.
    StagedSession {
        principal: &principal,
        session: &session,
        subject: identity.subject(),
        digest: &draft.digest,
    }
    .confirm(&mut tx, false)
    .await?;
    check_identity_age(identity)?;
    Ok(VerifiedOpenedSession {
        tx,
        principal,
        session,
    })
}

struct StagedSession<'a> {
    principal: &'a str,
    session: &'a str,
    subject: &'a str,
    digest: &'a [u8; 32],
}

impl StagedSession<'_> {
    async fn confirm(
        &self,
        tx: &mut Transaction<'_, Postgres>,
        require_active: bool,
    ) -> Result<(), SignInRefusal> {
        let exact: Option<bool> = sqlx::query_scalar(
            "SELECT p.privy_user_id=$1 AND p.id::text=$2
                 AND nullif(current_setting('app.principal_id',true),'')=$2
                 AND s.created_at=transaction_timestamp() AND s.last_active_at=s.created_at
                 AND (NOT $5 OR p.status='active')
             FROM users.principals p JOIN users.sessions s ON s.principal_id=p.id
             WHERE p.id=$2::text::uuid AND s.id=$3::text::uuid AND s.token_hash=$4 AND s.revoked_at IS NULL",
        )
        .bind(self.subject).bind(self.principal).bind(self.session).bind(self.digest.as_slice())
        .bind(require_active).fetch_optional(&mut **tx).await.map_err(db_unavailable)?;
        if exact != Some(true) {
            return Err(SignInRefusal::Unavailable);
        }
        Ok(())
    }
}

/// Stages only the verified subject, then consumes the existing real
/// PostgreSQL admission policy once. On success there is still no commit or
/// cookie. Nothing imports a request owner, session, or invite authority.
pub async fn stage_sign_in(
    pool: &PgPool,
    proof: VerifiedSignIn,
    draft: FreshSessionDraft,
    mode: AccessMode,
    invite: Option<&InviteDigest>,
) -> Result<AdmittedPostgres, SignInRefusal> {
    stage_verified(pool, &proof, draft, mode, invite)
        .await
        .map(|(admitted, _, _)| admitted)
}

async fn stage_verified(
    pool: &PgPool,
    proof: &VerifiedSignIn,
    draft: FreshSessionDraft,
    mode: AccessMode,
    invite: Option<&InviteDigest>,
) -> Result<(AdmittedPostgres, String, String), SignInRefusal> {
    proof.check_fresh()?;
    let digest = draft.digest;
    let opened = open_identity(pool, &proof.identity, draft).await?;
    if let Err(e) = proof.check_fresh() {
        opened.tx.rollback().await.map_err(db_unavailable)?;
        return Err(e);
    }
    let principal = opened.principal.clone();
    let session = opened.session.clone();
    let mut admitted = opened
        .evaluate(mode, invite)
        .await
        .map_err(SignInRefusal::Account)?;
    // A successful INSERT and policy read do not witness a surviving row.
    // Flush deferred validation, then check the same row before handing back
    // the still-uncommitted admission. Durable issuance needs its own witness.
    let witnessed = async {
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *admitted.scope.tx)
            .await
            .map_err(db_unavailable)?;
        StagedSession {
            principal: &principal,
            session: &session,
            subject: proof.identity.subject(),
            digest: &digest,
        }
        .confirm(&mut admitted.scope.tx, true)
        .await?;
        proof.check_fresh()
    }
    .await;
    if let Err(e) = witnessed {
        admitted
            .rollback()
            .await
            .map_err(|_| SignInRefusal::Unavailable)?;
        return Err(e);
    }
    Ok((admitted, principal, session))
}

#[cfg(test)]
mod commit_witness;

#[cfg(test)]
mod fixture;
