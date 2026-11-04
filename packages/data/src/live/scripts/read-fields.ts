/**
 * Reads the same fields of many hashes in one step. KEYS the hashes; ARGV the fields. Returns, per hash, the field
 * values in order, `false` for a field it does not hold.
 */
export const READ_FIELDS = `
local rows = {}
for i = 1, #KEYS do rows[i] = redis.call('HMGET', KEYS[i], unpack(ARGV)) end
return rows
`;
