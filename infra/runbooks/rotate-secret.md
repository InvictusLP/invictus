# Rotate a secret

Secrets are files in `.secrets/` (mode 700 directory), mounted read-only; the image entrypoint reads them once, at
container start. A rotation is a new file and a restart of the services that mount it, with no deploy.

## A token or key (`service_token`, `turnstile_secret`, `sentry_dsn`, `grafana_otlp`)

1. Write the new value to a new file next to the old one, then `mv` it over the old name.
2. `sh tooling/scripts/production-up.sh --force-recreate <service>` for each service that lists it under `secrets`
   in `infra/compose/production.yaml` (`api` for the first three, `collector` for `grafana_otlp`).
3. Revoke the old value at its provider once the service is healthy.

## A Redis password (`queue`, `cache`)

The Redis entrypoint hashes it at start, and the app URL files (`api_redis_url`, `worker_queue_redis_url`,
`worker_cache_redis_url`, `indexer_cache_redis_url`) hold it. Change the password file and every URL file that carries it,
then recreate the Redis service and its clients together: `sh tooling/scripts/production-up.sh --force-recreate queue
worker-queue worker-loops worker-history` for the queue, and `cache api indexer worker-loops` for the cache. Expect a short
interruption.

## A database login (`*_database_url`)

`POSTGRES_PASSWORD_FILE` is read only when Postgres first initialises its data, so changing the file alone changes
nothing. Set the new password in Postgres (`ALTER ROLE <role> PASSWORD '…'`), write the matching URL file, then recreate
the services that mount it.

Never put a secret value in a command line, a log or a pull request.
