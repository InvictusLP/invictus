/**
 * Appends swaps to a pool's stream and publishes the ones that were new, newest first. KEYS[1] the stream; ARGV[1] the
 * channel; ARGV[2] the stream's length; ARGV[3] its time to live in seconds; ARGV[4] '1' to publish a swap the stream
 * already holds too (a recovery of a publish that failed); ARGV[5…] an entry id and the swap as JSON, oldest first. An id not above the stream's last is refused by Redis: that swap was already published (or is older
 * than what the stream holds) and is neither stored nor published again unless ARGV[4] is '1'. Any other error is raised after the swaps
 * stored before it are published, so a retry finds them as duplicates and nothing is shown twice or lost. Returns how
 * many were published.
 */
export const SWAPS_ADD = `
local fresh = {}
local failure = nil
for i = 5, #ARGV, 2 do
  local ok, err = pcall(redis.call, 'XADD', KEYS[1], 'MAXLEN', ARGV[2], ARGV[i], 'j', ARGV[i + 1])
  if ok then
    table.insert(fresh, 1, ARGV[i + 1])
  elseif not string.find(tostring(err.err or err), 'equal or smaller than the target stream top item', 1, true) then
    failure = err
    break
  elseif ARGV[4] == '1' then
    table.insert(fresh, 1, ARGV[i + 1])
  end
end
if #fresh > 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[3])
  redis.call('PUBLISH', ARGV[1], '{"writer":"swaps","swaps":[' .. table.concat(fresh, ',') .. ']}')
end
if failure then return redis.error_reply(tostring(failure.err or failure)) end
return #fresh
`;
