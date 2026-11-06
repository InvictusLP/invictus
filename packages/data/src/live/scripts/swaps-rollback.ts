/**
 * Drops the swaps of a pool's stream that a reorg orphaned and, when it dropped any, tells the topic's watchers to read it again. KEYS[1] the
 * stream; ARGV[1] the channel; ARGV[2] the first entry id to drop; ARGV[3] the stream's time to live in seconds. A
 * stream refuses an id not above its last even after the entries are deleted, so the kept ones are written again to a
 * new stream. Returns how many were dropped.
 */
export const SWAPS_ROLLBACK = `
local kept = redis.call('XRANGE', KEYS[1], '-', '(' .. ARGV[2])
local held = redis.call('XLEN', KEYS[1])
redis.call('DEL', KEYS[1])
for _, entry in ipairs(kept) do
  redis.call('XADD', KEYS[1], entry[1], unpack(entry[2]))
end
if #kept > 0 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end
if held == #kept then return 0 end
redis.call('PUBLISH', ARGV[1], '{"writer":"reset"}')
return held - #kept
`;
