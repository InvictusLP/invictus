use super::*;

macro_rules! inspect {
    () => {
        "
local live, fence = KEYS[1], KEYS[2]
local owner, created, expiry, attempt = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local expires = tonumber(expiry)
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if now < tonumber(created) or expires <= now then
  return 0
end
local marker = redis.call('GET', fence)
if marker and (marker ~= attempt or redis.call('PEXPIRETIME', fence) ~= expires) then
  return 0
end
local exists = redis.call('EXISTS', live)
local v = redis.call('HMGET', live, 'principal', 'created_ms', 'attempt', 'revoked')
if exists ~= 0 and (v[1] ~= owner or v[2] ~= created or v[3] ~= attempt
  or redis.call('PEXPIRETIME', live) ~= expires) then
  return 0
end
"
    };
}

const CANCEL: &str = concat!(
    inspect!(),
    "
if (not marker and not redis.acl_check_cmd('SET', fence, attempt, 'NX', 'PXAT', expiry))
  or (exists ~= 0 and v[4] ~= '1' and not redis.acl_check_cmd('HSET', live, 'revoked', '1')) then
  return 0
end
if not marker and not redis.call('SET', fence, attempt, 'NX', 'PXAT', expiry) then
  return 0
end
if exists ~= 0 and v[4] ~= '1' then
  redis.call('HSET', live, 'revoked', '1')
end
return 1"
);

const VERIFY_CANCELLED: &str = concat!(
    inspect!(),
    "if marker and exists == 0 then return 1 end
if marker and v[4] == '1' then return 2 end
return 0"
);

#[derive(Debug, PartialEq, Eq)]
pub(in crate::postgres_admission::sign_in) enum CacheCancellation {
    FencedAbsent,
    FencedRevoked,
}

impl CommittedSession<'_> {
    pub(in crate::postgres_admission::sign_in) fn fence_key(&self) -> String {
        format!("fixture-native:session-cancel:{}", self.session)
    }

    pub(in crate::postgres_admission::sign_in) async fn cancel_exact_cache(
        &self,
        writer: &redis::Client,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<CacheCancellation, SignInRefusal> {
        if self
            .cache_cancel_command(writer, "EVAL", CANCEL, absolute_ms)
            .await?
            != 1
        {
            return Err(SignInRefusal::Unavailable);
        }
        self.observe_cancelled_cache(reader, absolute_ms).await
    }

    pub(in crate::postgres_admission::sign_in) async fn observe_cancelled_cache(
        &self,
        reader: &redis::Client,
        absolute_ms: i64,
    ) -> Result<CacheCancellation, SignInRefusal> {
        match self
            .cache_cancel_command(reader, "EVAL_RO", VERIFY_CANCELLED, absolute_ms)
            .await?
        {
            1 => Ok(CacheCancellation::FencedAbsent),
            2 => Ok(CacheCancellation::FencedRevoked),
            _ => Err(SignInRefusal::Unavailable),
        }
    }

    async fn cache_cancel_command(
        &self,
        client: &redis::Client,
        command: &str,
        script: &str,
        absolute_ms: i64,
    ) -> Result<i64, SignInRefusal> {
        let (live, created, expiry) = self.cache_expectation(absolute_ms)?;
        exact_command(
            client,
            command,
            script,
            &live,
            &self.principal,
            &self.session,
            (created, expiry),
        )
        .await
    }
}

#[cfg(all(test, feature = "public-v1"))]
pub(super) async fn cancel_observed(
    writer: &redis::Client,
    reader: &redis::Client,
    live: &str,
    principal: &str,
    attempt: &str,
    times: (i64, i64),
) -> Result<(), SignInRefusal> {
    if exact_command(writer, "EVAL", CANCEL, live, principal, attempt, times).await? != 1
        || !matches!(
            exact_command(
                reader,
                "EVAL_RO",
                VERIFY_CANCELLED,
                live,
                principal,
                attempt,
                times
            )
            .await?,
            1 | 2
        )
    {
        return Err(SignInRefusal::Unavailable);
    }
    Ok(())
}

async fn exact_command(
    client: &redis::Client,
    command: &str,
    script: &str,
    live: &str,
    principal: &str,
    attempt: &str,
    (created, expiry): (i64, i64),
) -> Result<i64, SignInRefusal> {
    let result: i64 = tokio::time::timeout(REDIS_BUDGET, async {
        let mut conn = client.get_multiplexed_async_connection().await?;
        redis::cmd(command)
            .arg(script)
            .arg(2)
            .arg(live)
            .arg(format!("fixture-native:session-cancel:{attempt}"))
            .arg(principal)
            .arg(created)
            .arg(expiry)
            .arg(attempt)
            .query_async(&mut conn)
            .await
    })
    .await
    .map_err(|_| SignInRefusal::Unavailable)?
    .map_err(|_: redis::RedisError| SignInRefusal::Unavailable)?;
    Ok(result)
}
