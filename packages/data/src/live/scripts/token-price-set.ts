/**
 * Stores a token's price and publishes it when it changed. KEYS[1] the token's hash; ARGV[1] the channel; ARGV[2] the
 * message; ARGV[3] the revision (a block number, below 2^53); ARGV[4] the price as JSON. A revision not newer than the
 * held one is refused. A newer revision with the same price only moves the revision, so a price that did not change is
 * not pushed again. Returns 1 when the price was stored and published, 0 otherwise.
 */
export const TOKEN_PRICE_SET = `
local held = redis.call('HGET', KEYS[1], 'rev')
if held and tonumber(held) >= tonumber(ARGV[3]) then return 0 end
if redis.call('HGET', KEYS[1], 'price') == ARGV[4] then
  redis.call('HSET', KEYS[1], 'rev', ARGV[3])
  return 0
end
redis.call('HSET', KEYS[1], 'rev', ARGV[3], 'price', ARGV[4])
redis.call('PUBLISH', ARGV[1], ARGV[2])
return 1
`;
