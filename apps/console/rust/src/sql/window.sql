WITH bounds AS (
 SELECT date_trunc('milliseconds',coalesce($2::text::timestamptz,now())) AS finish),
 dates AS (SELECT date_trunc('milliseconds',coalesce($1::text::timestamptz,finish-interval '7 days')) AS start,finish FROM bounds)
 SELECT start::text,finish::text FROM dates WHERE start<finish AND finish-start<=interval '31 days'
 AND ($3::text IS NULL OR pg_input_is_valid($3,'timestamptz'))
