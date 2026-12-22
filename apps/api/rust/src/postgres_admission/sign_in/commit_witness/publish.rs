use super::*;

const STAGE_SCOPE: &str = "fixture-native:session-stage:";

const PUBLISH_FRESH: &str = "
if #KEYS ~= 3 or #ARGV ~= 4 then
  return 0
end
local stage, live, fence = KEYS[1], KEYS[2], KEYS[3]
local owner, created, expiry, attempt = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local write = {'HSET', stage, 'principal', owner, 'created_ms', created, 'seen_ms', created, 'attempt', attempt}
if not redis.acl_check_cmd('EXISTS', stage, live, fence)
  or not redis.acl_check_cmd(unpack(write))
  or not redis.acl_check_cmd('TIME')
  or not redis.acl_check_cmd('PEXPIREAT', stage, expiry)
  or not redis.acl_check_cmd('PEXPIRETIME', stage)
  or not redis.acl_check_cmd('RENAMENX', stage, live) then
  return 0
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if now < tonumber(created) or now >= tonumber(expiry) or redis.call('EXISTS', stage, live, fence) ~= 0 then
  return 0
end
if redis.call(unpack(write)) ~= 4
  or redis.call('PEXPIREAT', stage, expiry) ~= 1
  or redis.call('PEXPIRETIME', stage) ~= tonumber(expiry) then
  return 0
end
if redis.call('EXISTS', fence) ~= 0 then
  return 0
end
return redis.call('RENAMENX', stage, live)";

#[derive(Debug, PartialEq, Eq)]
pub(in crate::postgres_admission::sign_in) enum PublicationRefusal {
    Preflight,
    WriteUnconfirmed,
    Rejected,
    Aborted {
        phase: AbortPhase,
        sql_revoked: bool,
        cache: Option<CacheCancellation>,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub(in crate::postgres_admission::sign_in) enum AbortPhase {
    WriterUnconfirmed,
    ConfirmationRejected,
}

impl CommittedSession<'_> {
    pub(in crate::postgres_admission::sign_in) fn stage_key(&self) -> String {
        // Exact DB-generated session UUID, never a browser value.
        format!("{STAGE_SCOPE}{}", self.session)
    }

    pub(in crate::postgres_admission::sign_in) async fn publish_and_confirm(
        &self,
        pool: &PgPool,
        writer: &redis::Client,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<Instant, PublicationRefusal> {
        self.verify(pool)
            .await
            .map_err(|_| PublicationRefusal::Preflight)?;
        match self.publish_cache(writer, absolute_ms).await {
            Ok(()) => {
                self.finish_published(pool, writer, reader, absolute_ms)
                    .await
            }
            Err(PublicationRefusal::WriteUnconfirmed) => Err(self
                .close_unreleased(
                    pool,
                    writer,
                    reader,
                    absolute_ms,
                    AbortPhase::WriterUnconfirmed,
                )
                .await),
            Err(error) => Err(error),
        }
    }

    pub(in crate::postgres_admission::sign_in) async fn finish_published(
        &self,
        pool: &PgPool,
        writer: &redis::Client,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<Instant, PublicationRefusal> {
        if let Ok(deadline) = self.cache_deadline(pool, reader, absolute_ms).await {
            return Ok(deadline);
        }
        Err(self
            .close_unreleased(
                pool,
                writer,
                reader,
                absolute_ms,
                AbortPhase::ConfirmationRejected,
            )
            .await)
    }

    async fn close_unreleased(
        &self,
        pool: &PgPool,
        writer: &redis::Client,
        reader: &redis::Client,
        absolute_ms: i64,
        phase: AbortPhase,
    ) -> PublicationRefusal {
        // Both are attempted even if one refuses; neither success implies
        // the other, and neither may turn issuance failure into success.
        let sql_revoked = self.revoke_exact_sql(pool).await.is_ok();
        let cache = self
            .cancel_exact_cache(writer, reader, absolute_ms)
            .await
            .ok();
        PublicationRefusal::Aborted {
            phase,
            sql_revoked,
            cache,
        }
    }

    pub(in crate::postgres_admission::sign_in) async fn publish_cache(
        &self,
        writer: &redis::Client,
        absolute_ms: i64,
    ) -> Result<(), PublicationRefusal> {
        let (live, created, expiry) = self
            .cache_expectation(absolute_ms)
            .map_err(|_| PublicationRefusal::Preflight)?;
        let accepted: i64 = tokio::time::timeout(REDIS_BUDGET, async {
            let mut conn = writer.get_multiplexed_async_connection().await?;
            redis::cmd("EVAL")
                .arg(PUBLISH_FRESH)
                .arg(3)
                .arg(self.stage_key())
                .arg(live)
                .arg(self.fence_key())
                .arg(&self.principal)
                .arg(created)
                .arg(expiry)
                .arg(&self.session)
                .query_async(&mut conn)
                .await
        })
        .await
        .map_err(|_| PublicationRefusal::WriteUnconfirmed)?
        .map_err(|_: redis::RedisError| PublicationRefusal::WriteUnconfirmed)?;
        if accepted != 1 {
            return Err(PublicationRefusal::Rejected);
        }
        Ok(())
    }
}
