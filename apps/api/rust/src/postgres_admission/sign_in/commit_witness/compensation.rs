use super::*;

macro_rules! exact_owner_session {
    () => {
        "s.principal_id=$1::text::uuid AND s.id=$2::text::uuid AND s.token_hash=$3
         AND s.public_id=$6 AND extract(epoch FROM s.created_at)*1000000=$5::bigint::numeric
         AND EXISTS(SELECT 1 FROM users.principals p WHERE p.id=s.principal_id AND p.privy_user_id=$4)"
    };
}

impl CommittedSession<'_> {
    pub(in crate::postgres_admission::sign_in) async fn revoke_exact_sql(
        &self,
        pool: &PgPool,
    ) -> Result<i64, SignInRefusal> {
        // An existing committed capability authorizes this exact cleanup even
        // after its proof expires, never a lookup by a user-provided cookie.
        let mut tx = self.scoped_receipt_tx(pool, false).await?;
        let written: Option<i64> = sqlx::query_scalar(concat!(
            "UPDATE users.sessions s SET revoked_at=statement_timestamp() WHERE ",
            exact_owner_session!(),
            " AND s.revoked_at IS NULL RETURNING (extract(epoch FROM s.revoked_at)*1000000)::bigint",
        ))
        .bind(&self.principal).bind(&self.session).bind(self.digest.as_slice())
        .bind(self.proof.identity.subject()).bind(self.created_us).bind(&self.public_id)
        .fetch_optional(&mut *tx).await.map_err(db_unavailable)?;
        sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
            .execute(&mut *tx)
            .await
            .map_err(db_unavailable)?;
        let precommit = self.revoked_at(&mut tx).await?;
        if written.is_some_and(|stamp| stamp != precommit) {
            return Err(SignInRefusal::Unavailable);
        }
        tx.commit().await.map_err(db_unavailable)?;

        let mut check = self.scoped_receipt_tx(pool, true).await?;
        let durable = self.revoked_at(&mut check).await?;
        if durable != precommit {
            return Err(SignInRefusal::Unavailable);
        }
        check.commit().await.map_err(db_unavailable)?;
        Ok(durable)
    }

    async fn revoked_at(&self, tx: &mut Transaction<'_, Postgres>) -> Result<i64, SignInRefusal> {
        sqlx::query_scalar(concat!(
            "SELECT (extract(epoch FROM s.revoked_at)*1000000)::bigint FROM users.sessions s WHERE ",
            exact_owner_session!(),
            " AND isfinite(s.revoked_at) AND s.revoked_at>=s.created_at AND s.revoked_at<=statement_timestamp()",
        ))
        .bind(&self.principal).bind(&self.session).bind(self.digest.as_slice())
        .bind(self.proof.identity.subject()).bind(self.created_us).bind(&self.public_id)
        .fetch_optional(&mut **tx).await.map_err(db_unavailable)?
        .ok_or(SignInRefusal::Unavailable)
    }
}
