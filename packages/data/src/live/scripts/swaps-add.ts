/**
 * Appends swaps to a pool's stream and publishes the ones that were new, newest first. KEYS[1] the stream; ARGV[1] the
 * channel; ARGV[2] the stream's length; ARGV[3] its time to live in seconds; ARGV[4…] an entry id and the swap as JSON,
 * oldest first. An id not above the stream's last is refused by Redis: that swap was already published (or is older
 * than what the stream holds) and is neither stored nor published again. Returns how many were new.
 */
export const SWAPS_ADD = `
local fresh = {}
for i = 4, #ARGV, 2 do
  if pcall(redis.call, 'XADD', KEYS[1], 'MAXLEN', ARGV[2], ARGV[i], 'j', ARGV[i + 1]) then
    table.insert(fresh, 1, ARGV[i + 1])
  end
end
if #fresh == 0 then return 0 end
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('PUBLISH', ARGV[1], '{"writer":"swaps","swaps":[' .. table.concat(fresh, ',') .. ']}')
return #fresh
`;
