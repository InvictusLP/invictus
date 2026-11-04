/**
 * Reads the members due by `ARGV[1]` (Unix ms, inclusive), earliest first, at most `ARGV[2]`. Read only: a crash
 * after it loses nothing. Returns member and deadline pairs, flat.
 */
export const DUE_TAKE = `
local limit = tonumber(ARGV[2])
if tonumber(ARGV[1]) == nil or limit == nil or limit < 1 then return redis.error_reply('expected a deadline and a limit') end
return redis.call('ZRANGE', KEYS[1], '-inf', ARGV[1], 'BYSCORE', 'LIMIT', 0, limit, 'WITHSCORES')
`;
