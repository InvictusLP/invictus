/**
 * Writes fields into a hash only when the writer's revision is newer than the one held under the same revision field.
 * KEYS[1] the hash; ARGV[1] the revision field (`rev` for the event writer, `readRev` for the read writer); ARGV[2]
 * the revision as 19 digits; ARGV[3…] field and value pairs. Returns 1 when written, 0 when the held revision is the
 * same or newer. Revisions compare as strings because Lua numbers are doubles, exact only below 2^53.
 */
export const SET_IF_NEWER = `
local width = 19
local revision = ARGV[2]
if #revision ~= width or string.find(revision, '^%d+$') == nil then
  return redis.error_reply('revision must be ' .. width .. ' digits')
end
if #ARGV < 4 or #ARGV % 2 ~= 0 then
  return redis.error_reply('expected a revision field, a revision and field/value pairs')
end
local held = redis.call('HGET', KEYS[1], ARGV[1])
if held then
  if #held ~= width then return redis.error_reply('held revision is not ' .. width .. ' digits') end
  if held >= revision then return 0 end
end
local pairs = { ARGV[1], revision }
for i = 3, #ARGV do pairs[#pairs + 1] = ARGV[i] end
redis.call('HSET', KEYS[1], unpack(pairs))
return 1
`;
