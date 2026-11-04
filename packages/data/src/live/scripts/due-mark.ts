/**
 * Marks members due: ZADD with LT, so a member is added or moved earlier and never later. KEYS[1] the due set;
 * ARGV pairs of deadline (Unix ms) and member. Returns how many members were added or moved.
 */
export const DUE_MARK = `
if #ARGV == 0 or #ARGV % 2 ~= 0 then return redis.error_reply('expected deadline/member pairs') end
local changed = 0
local chunk = {}
for i = 1, #ARGV, 2 do
  local deadline = tonumber(ARGV[i])
  if deadline == nil or deadline ~= deadline or deadline == math.huge or deadline == -math.huge or deadline ~= math.floor(deadline) then
    return redis.error_reply('deadline is not a whole number')
  end
  chunk[#chunk + 1] = ARGV[i]
  chunk[#chunk + 1] = ARGV[i + 1]
  if #chunk >= 1000 or i + 1 >= #ARGV then
    changed = changed + redis.call('ZADD', KEYS[1], 'LT', 'CH', unpack(chunk))
    chunk = {}
  end
end
return changed
`;
