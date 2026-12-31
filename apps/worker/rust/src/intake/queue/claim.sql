WITH candidate AS MATERIALIZED (
  SELECT kind,key,attempts=max_attempts AS exhausted
  FROM worker_job.jobs WHERE kind=$1 AND ($3::text IS NULL OR starts_with(key,$3||':')) AND (
    (state='queued' AND due_at<=statement_timestamp()) OR
    (state='leased' AND lease_until<=statement_timestamp()))
  ORDER BY coalesce(lease_until,due_at),key
  LIMIT 1 FOR UPDATE SKIP LOCKED
)
UPDATE worker_job.jobs j
SET state=CASE WHEN c.exhausted THEN 'dead' ELSE 'leased' END,
    attempts=CASE WHEN c.exhausted THEN attempts ELSE attempts+1 END,
    lease_owner=CASE WHEN NOT c.exhausted THEN gen_random_uuid() END,
    lease_until=CASE WHEN NOT c.exhausted THEN clock_timestamp()+$2::integer * interval '1 ms' END,
    fence=fence+1,
    terminal_code=CASE WHEN c.exhausted THEN 'final_lease_expired' END,
    finished_at=CASE WHEN c.exhausted THEN clock_timestamp() END,
    last_error=CASE WHEN j.state='leased' THEN 'lease_expired' ELSE last_error END
FROM candidate c WHERE (j.kind,j.key)=(c.kind,c.key)
RETURNING j.key,j.payload,j.lease_owner::text,j.fence,j.state
