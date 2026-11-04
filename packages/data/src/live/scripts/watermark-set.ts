/**
 * Stores a chain's watermark and publishes it, unless the one held is for a later block, so a late writer never moves
 * it back. KEYS[1] the watermark hash; ARGV[1] the channel; ARGV[2] the message; ARGV[3] the block; ARGV[4] the block
 * time and ARGV[5] the flush time, both Unix ms. Returns 1 when written, 0 when the held block is later. Blocks compare
 * as numbers: they stay far below 2^53.
 */
export const WATERMARK_SET = `
local held = redis.call('HGET', KEYS[1], 'block')
if held and tonumber(held) > tonumber(ARGV[3]) then return 0 end
redis.call('HSET', KEYS[1], 'block', ARGV[3], 'blockTimeMs', ARGV[4], 'flushedAtMs', ARGV[5])
redis.call('PUBLISH', ARGV[1], ARGV[2])
return 1
`;
