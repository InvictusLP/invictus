WITH summary AS (
  SELECT count(*) AS n, max(refreshed_at) AS latest FROM compliance.sanctioned_addresses
)
SELECT CASE
 WHEN latest IS NULL THEN json_build_object('state','unavailable','reason','the list has not been loaded yet')
 WHEN $1::text IS NULL THEN json_build_object('state','exact','count',n,'refreshedAt',to_char(latest AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 WHEN s.address IS NULL THEN json_build_object('state','exact','listed',false,'listRefreshedAt',to_char(latest AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 ELSE json_build_object('state','exact','listed',true,'entry',s.list_entry,
        'listedOn',to_char(s.listed_on,'YYYY-MM-DD'),'listRefreshedAt',to_char(s.refreshed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 END::text
FROM summary LEFT JOIN compliance.sanctioned_addresses s ON s.vm=$1 AND s.address=$2::bytea
