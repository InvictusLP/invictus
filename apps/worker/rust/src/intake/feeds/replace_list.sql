WITH listed AS MATERIALIZED (
 SELECT vm,decode(address,'hex') AS address,entry
 FROM jsonb_to_recordset($1::text::jsonb) AS x(vm text,address text,entry text)
), fresh AS (
 SELECT stamp FROM (SELECT timestamptz 'epoch'+$2::bigint*interval '1 ms' AS stamp) t
 WHERE EXISTS(SELECT FROM listed)
 AND NOT EXISTS(SELECT FROM compliance.sanctioned_addresses WHERE refreshed_at>stamp)
), stored AS (
 INSERT INTO compliance.sanctioned_addresses(vm,address,list_entry,refreshed_at)
 SELECT vm,address,entry,stamp FROM listed CROSS JOIN fresh
 ON CONFLICT(vm,address) DO UPDATE SET list_entry=excluded.list_entry,refreshed_at=excluded.refreshed_at
), removed AS (
 DELETE FROM compliance.sanctioned_addresses s WHERE EXISTS(SELECT FROM fresh)
 AND NOT EXISTS(SELECT FROM listed l WHERE (s.vm,s.address)=(l.vm,l.address))
)
SELECT EXISTS(SELECT FROM fresh)
