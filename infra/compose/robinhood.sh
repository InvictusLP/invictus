#!/bin/sh
set -eu
export COMPOSE_DISABLE_ENV_FILE=1

compose() {
  docker compose -p invictus-robinhood --profile '*' -f infra/compose/compose-base.yaml \
    -f infra/compose/local.yaml -f infra/compose/rust.yaml "$@"
}
live() {
  compose -f infra/compose/robinhood.yaml "$@"
}
sql() {
  compose exec -T -e PGOPTIONS=-cstatement_timeout=5000 postgres psql -Xq -v ON_ERROR_STOP=1 -U postgres -d invictus "$@"
}

case "${1:-}" in
  down) compose down; exit ;;
  '') for service in certify api worker-history indexer web; do compose build "$service"; done ;;
  --no-build) ;;
  *) echo 'Usage: sh infra/compose/robinhood.sh [--no-build|down]' >&2; exit 2 ;;
esac

compose up -d --no-build --wait --wait-timeout 180 api worker-queue worker-dispatch worker-history web
sql <<'SQL'
INSERT INTO system.settings(key,value) VALUES ('indexer.evm','{"eip155:4663":{"maxRange":100}}')
ON CONFLICT DO NOTHING;
SELECT count(*) AS pools_before FROM market.pools;
SQL
if [ "$(sql -Atc "SELECT value->'eip155:4663'->>'maxRange' FROM system.settings WHERE key='indexer.evm'")" != 100 ]; then
  echo 'Expected a local Robinhood maxRange of 100; existing settings left unchanged.' >&2
  exit 1
fi

echo "Discover: http://$(compose port web 3000)/"
live up -d --no-build --no-deps --wait --wait-timeout 60 indexer worker-history
sql -c "SELECT latest_block AS block_at_readiness FROM network.heads JOIN network.chains USING(chain_no) WHERE slug='robinhood'"
live wait indexer
live wait worker-history
compose up -d --no-build --no-deps --wait --wait-timeout 60 worker-history
sql <<'SQL'
SELECT h.latest_block, h.latest_time, (SELECT count(*) FROM market.swaps WHERE chain_no=c.chain_no) AS swaps
FROM network.chains c LEFT JOIN network.heads h USING(chain_no) WHERE c.slug='robinhood';
WITH cards AS (
  SELECT p.pool_id, bool_and(t.decimals IS NOT NULL AND nullif(t.symbol,'') IS NOT NULL
    AND nullif(t.name,'') IS NOT NULL) AS complete
  FROM market.pool_cards p JOIN network.chains c USING(chain_no)
  JOIN asset.tokens t ON t.token_id IN (p.base_token_id,p.quote_token_id)
  WHERE c.slug='robinhood' GROUP BY p.pool_id
)
SELECT count(*) AS cards, count(*) FILTER (WHERE NOT complete) AS missing_token_metadata FROM cards;
SELECT '0x'||encode(t.address,'hex') AS token, concat_ws(', ',
  CASE WHEN nullif(t.symbol,'') IS NULL THEN 'symbol' END,
  CASE WHEN nullif(t.name,'') IS NULL THEN 'name' END,
  CASE WHEN t.decimals IS NULL THEN 'decimals' END) AS unavailable_after_chain_read
FROM asset.tokens t JOIN network.chains c USING(chain_no)
WHERE c.slug='robinhood' AND (nullif(t.symbol,'') IS NULL OR nullif(t.name,'') IS NULL OR t.decimals IS NULL)
ORDER BY t.token_id LIMIT 60;
SQL
