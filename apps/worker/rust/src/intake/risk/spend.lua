-- One UTC month of daily security counters, today last. Security uses
-- the entire cap. Reserve the complete group before making any request.
local cap = tonumber(ARGV[1])
local left = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local previous = 0
for i,key in ipairs(KEYS) do
    local raw = redis.call('GET',key) or '0'
    if not string.match(raw,'^%d+$') then return -1 end
    local spent = tonumber(raw)
    if spent > cap then return 0 end
    if i == #KEYS then
        if (spent + cost) * left > cap - previous then return 0 end
        redis.call('INCRBY',key,cost)
        redis.call('EXPIRE',key,3456000)
        return 1
    end
    previous = previous + spent
end
return -1
