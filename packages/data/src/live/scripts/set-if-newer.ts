/**
 * Writes fields into a hash only when the writer's revision is newer than the one held under the same revision field,
 * and in the same step publishes the delta, so a retry can never find the state stored without its notification.
 * KEYS[1] the hash; ARGV[1] the channel and ARGV[2] the message (an empty channel publishes nothing); ARGV[3] the
 * revision field (`rev` for the event writer, `readRev` for the read writer); ARGV[4] the revision as 19 digits;
 * ARGV[5…] field and value pairs, none named `rev` or `readRev`. Returns 1 when written, 0 when the held revision is
 * newer, or the same for the event writer (the read writer's fields at one block merge). Revisions compare as strings because Lua numbers are doubles, exact only below 2^53.
 */
export const SET_IF_NEWER = `
local width = 19
local revisionField = ARGV[3]
local revision = ARGV[4]
if revisionField ~= 'rev' and revisionField ~= 'readRev' then
  return redis.error_reply('the revision field is rev or readRev')
end
if #revision ~= width or string.find(revision, '^%d+$') == nil then
  return redis.error_reply('revision must be ' .. width .. ' digits')
end
if #ARGV < 6 or #ARGV % 2 ~= 0 then
  return redis.error_reply('expected a channel, a message, a revision field, a revision and field/value pairs')
end
for i = 5, #ARGV, 2 do
  if ARGV[i] == 'rev' or ARGV[i] == 'readRev' then
    return redis.error_reply('a field cannot be named like a revision field')
  end
end
local held = redis.call('HGET', KEYS[1], revisionField)
if held then
  if #held ~= width then return redis.error_reply('held revision is not ' .. width .. ' digits') end
  -- Two passes may read different field groups of a pool at one block, so the read writer's equal revision merges.
  if held > revision or (held == revision and revisionField == 'rev') then return 0 end
end
local pairs = { revisionField, revision }
for i = 5, #ARGV do pairs[#pairs + 1] = ARGV[i] end
redis.call('HSET', KEYS[1], unpack(pairs))
if ARGV[1] ~= '' then redis.call('PUBLISH', ARGV[1], ARGV[2]) end
return 1
`;
