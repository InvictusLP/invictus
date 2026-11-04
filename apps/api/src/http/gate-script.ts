/**
 * Resolves the session, spends rate-limit cost (GCRA) and marks the session touched, in one Redis call.
 * KEYS[1] the session hash, KEYS[2] its touch mark. ARGV: 1 `1` when the request carried a session cookie; 2 the
 * rate-limit key prefix; 3 the client address; 4 the cost; 5/6 emission interval and tolerance in ms of the public
 * bucket; 7/8 the same for the private bucket; 9 idle limit ms; 10 absolute limit ms; 11 the clock in ms, or empty to
 * use Redis's own. The rate-limit key is built here, from the session's principal or the address, so it is known only
 * after the session is read; this needs a single-node Redis, which the cache is.
 * The session hash holds `principal`, `created_ms` and `seen_ms`; a `revoked` field marks a tombstone.
 * Returns {state, retryAfterMs, principal, touch}: state `anon` (no cookie), `miss` (cookie unknown: handled as
 * anonymous), `ok`, `deny` (revoked or expired) or `limit`.
 */
export const GATE = `
local now = tonumber(ARGV[11])
if now == nil then
  local t = redis.call('TIME')
  now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local state, principal = 'anon', ''
if ARGV[1] == '1' then
  local s = redis.call('HMGET', KEYS[1], 'principal', 'created_ms', 'seen_ms', 'revoked')
  if s[4] then
    state = 'deny'
  elseif not s[1] then
    state = 'miss'
  elseif now - tonumber(s[3]) > tonumber(ARGV[9]) or now - tonumber(s[2]) > tonumber(ARGV[10]) then
    state = 'deny'
  else
    state = 'ok'
    principal = s[1]
  end
end
if state == 'deny' then return {state, 0, '', 0} end
local class, id, interval, tolerance = 'public', ARGV[3], tonumber(ARGV[5]), tonumber(ARGV[6])
if state == 'ok' then class, id, interval, tolerance = 'private', principal, tonumber(ARGV[7]), tonumber(ARGV[8]) end
local key = ARGV[2] .. class .. ':' .. id
local tat = tonumber(redis.call('GET', key)) or 0
if tat < now then tat = now end
local next = tat + tonumber(ARGV[4]) * interval
if next - now > tolerance + interval then
  return {'limit', math.ceil(next - now - tolerance - interval), principal, 0}
end
redis.call('SET', key, string.format('%.0f', next), 'PX', math.ceil(next - now))
local touch = 0
if state == 'ok' and redis.call('SET', KEYS[2], '1', 'NX', 'PX', 60000) then touch = 1 end
return {state, 0, principal, touch}
`;
