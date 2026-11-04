/**
 * A read of a taken member failed. If its deadline is still the one taken, counts the failure and either puts the
 * member back at the retry deadline or, at the last attempt, drops it with its counter; a member marked again
 * meanwhile is left as it is. KEYS[1] the due set, KEYS[2] the failure counters; ARGV member, deadline taken, retry
 * deadline, attempts allowed. Returns {outcome, attempts}: 0 marked again, 1 put back, 2 given up.
 */
export const DUE_FAIL = `
local held = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not held or tonumber(held) ~= tonumber(ARGV[2]) then return {0, 0} end
local attempts = redis.call('HINCRBY', KEYS[2], ARGV[1], 1)
if attempts >= tonumber(ARGV[4]) then
  redis.call('ZREM', KEYS[1], ARGV[1])
  redis.call('HDEL', KEYS[2], ARGV[1])
  return {2, attempts}
end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
return {1, attempts}
`;
