//! Local-only owner-bound logout; SQL is authoritative when Redis fails.
use super::{account_read::*, *};

const ORIGIN: &str = "https://invictus-fixture.invalid";

pub(in crate::postgres_admission::sign_in) async fn delete_session(
    pool: &PgPool,
    writer: &redis::Client,
    reader: &redis::Client,
    headers: &HeaderMap,
) -> Response {
    let mut origins = headers.get_all(header::ORIGIN).iter();
    if origins.next().and_then(|v| v.to_str().ok()) != Some(ORIGIN) || origins.next().is_some() {
        return problem(StatusCode::FORBIDDEN, "origin_rejected");
    }
    let Some(digest) = inbound_digest(headers) else {
        return problem(StatusCode::UNAUTHORIZED, "unauthorized");
    };
    let Some(expected) = expected(headers) else {
        return problem(
            StatusCode::PRECONDITION_REQUIRED,
            "account_binding_required",
        );
    };
    match revoke(pool, writer, reader, &digest, expected).await {
        Ok(true) => (
            StatusCode::NO_CONTENT,
            [
                (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
                (header::SET_COOKIE, HeaderValue::from_static(
                    "__Host-invictus_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0",
                )),
            ],
        ).into_response(),
        Ok(false) => problem(StatusCode::UNAUTHORIZED, "unauthorized"),
        Err(_) => unavailable(),
    }
}

async fn revoke(
    pool: &PgPool,
    writer: &redis::Client,
    reader: &redis::Client,
    digest: &[u8; 32],
    expected: &str,
) -> Result<bool, SignInRefusal> {
    let key = format!("{REDIS_SCOPE}{}", hex(digest));
    let Some((w, deadline)) = cached(reader, &key, None, true).await? else {
        return Ok(false);
    };
    if binding(digest, &w.0) != expected || Instant::now() >= deadline {
        return Ok(false);
    }
    let mut tx = owner_transaction(pool, &w.0, false).await?;
    let Some((created, prior)) = observe(&mut tx, digest, &w, true).await? else {
        return Ok(false);
    };
    if Instant::now() >= deadline {
        return Ok(false);
    }
    let written = if let Some(prior) = prior {
        prior
    } else {
        // Only an exact, still-live cache witness can initiate a new write.
        // Recovery of an already revoked SQL row may use a revoked cache row.
        let Some((active, until)) = cached(reader, &key, Some(&w.1), false).await? else {
            return Ok(false);
        };
        if active != w || Instant::now() >= deadline.min(until) {
            return Ok(false);
        }
        sqlx::query_scalar(
            "UPDATE users.sessions SET revoked_at=statement_timestamp()
            WHERE principal_id=$1::text::uuid AND id=$2::text::uuid AND token_hash=$3
              AND extract(epoch FROM created_at)*1000000=$4::bigint::numeric
              AND revoked_at IS NULL RETURNING (extract(epoch FROM revoked_at)*1000000)::bigint",
        )
        .bind(&w.0)
        .bind(&w.1)
        .bind(digest.as_slice())
        .bind(created)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_unavailable)?
        .ok_or(SignInRefusal::Unavailable)?
    };
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(&mut *tx)
        .await
        .map_err(db_unavailable)?;
    let receipt = Some((created, Some(written)));
    if written < created || observe(&mut tx, digest, &w, false).await? != receipt {
        return Err(SignInRefusal::Unavailable);
    }
    tx.commit().await.map_err(db_unavailable)?;

    let mut after = owner_transaction(pool, &w.0, true).await?;
    if observe(&mut after, digest, &w, false).await? != receipt {
        return Err(SignInRefusal::Unavailable);
    }
    after.commit().await.map_err(db_unavailable)?;
    super::super::cancellation::cancel_observed(writer, reader, &key, &w.0, &w.1, (w.2, w.3))
        .await?;
    Ok(true)
}

async fn observe(
    tx: &mut Transaction<'_, Postgres>,
    digest: &[u8; 32],
    w: &Witness,
    lock: bool,
) -> Result<Option<(i64, Option<i64>)>, SignInRefusal> {
    macro_rules! row {
        () => {
            "SELECT (extract(epoch FROM created_at)*1000000)::bigint,
             (extract(epoch FROM revoked_at)*1000000)::bigint FROM users.sessions
         WHERE principal_id=$1::text::uuid AND id=$2::text::uuid AND token_hash=$3
           AND floor(extract(epoch FROM created_at)*1000)=$4::bigint::numeric
           AND created_at<=statement_timestamp()
           AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=created_at
                  AND revoked_at<=statement_timestamp()))"
        };
    }
    let sql = if lock {
        concat!(row!(), " FOR UPDATE")
    } else {
        row!()
    };
    sqlx::query_as(sql)
        .bind(&w.0)
        .bind(&w.1)
        .bind(digest.as_slice())
        .bind(w.2)
        .fetch_optional(&mut **tx)
        .await
        .map_err(db_unavailable)
}
