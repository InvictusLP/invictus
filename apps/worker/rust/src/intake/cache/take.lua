
local limit = tonumber(ARGV[2])
if tonumber(ARGV[1]) == nil or limit == nil or limit < 1 then return redis.error_reply('expected a deadline and a limit') end
return redis.call('ZRANGE', KEYS[1], '-inf', ARGV[1], 'BYSCORE', 'LIMIT', 0, limit, 'WITHSCORES')
