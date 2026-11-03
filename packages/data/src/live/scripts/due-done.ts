/**
 * Removes taken members whose deadline is still the one that was taken, so a member marked again meanwhile stays.
 * KEYS[1] the due set; ARGV pairs of member and the deadline taken. Returns how many were removed.
 */
export const DUE_DONE = `
if #ARGV == 0 or #ARGV % 2 ~= 0 then return redis.error_reply('expected member/deadline pairs') end
local removed = 0
for i = 1, #ARGV, 2 do
  local held = redis.call('ZSCORE', KEYS[1], ARGV[i])
  if held and tonumber(held) == tonumber(ARGV[i + 1]) then
    removed = removed + redis.call('ZREM', KEYS[1], ARGV[i])
  end
end
return removed
`;
