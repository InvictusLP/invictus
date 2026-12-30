#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
staging=false
if [ -f .env ] && grep -Fxq 'INVICTUS_ENV=staging' .env; then
  staging=true
fi
case "${INVICTUS_ENV:-}" in
  staging) [ "$staging" = true ] || { echo 'Staging requires INVICTUS_ENV=staging in .env' >&2; exit 1; } ;;
  '') ;;
  *) [ "$staging" = false ] || { echo 'The shell environment disagrees with the staging .env' >&2; exit 1; } ;;
esac
# A directory this script makes is private to its user; one that already exists (for instance root-owned, mode 700, for
# an operator who may only run Docker) is the deployment's own and is left as it is.
[ -d .secrets ] || mkdir .secrets
# Sentry is optional: where this user can write the directory and no DSN file exists, make an empty one, mode 644 so the
# container's node user can read the mounted file. Elsewhere the deployment provides the file, empty or not, and a
# missing one stops `up` and names the secret.
if [ -w .secrets ] && [ ! -e .secrets/sentry_dsn ]; then
  (umask 022; set -C; : > .secrets/sentry_dsn)
fi
# The Telegram bot token is optional the same way: without it the bot app takes the webhook and sends nothing.
if [ -w .secrets ] && [ ! -e .secrets/telegram_bot_token ]; then
  (umask 022; set -C; : > .secrets/telegram_bot_token)
fi
# Preserve the conventional key file when configured; otherwise mount an empty optional key.
if [ -z "${WORKER_CODEX_API_KEY_FILE:-}" ] && [ -f .secrets/worker_codex_api_key ]; then
  WORKER_CODEX_API_KEY_FILE="$(pwd)/.secrets/worker_codex_api_key"
  export WORKER_CODEX_API_KEY_FILE
fi
# An optional deployment overlay supplies chain-specific RPC secret mounts (see production.yaml).
# Relative overlay paths are from the repository root; Compose resource paths remain relative to compose-base.yaml.
set -- --profile apps up -d --wait "$@"
if [ -n "${INVICTUS_COMPOSE_OVERLAY:-}" ]; then
  set -- -f "$INVICTUS_COMPOSE_OVERLAY" "$@"
fi
if [ "$staging" = true ]; then
  set -- -f infra/compose/staging.yaml "$@"
fi
docker compose --env-file .env -f infra/compose/compose-base.yaml -f infra/compose/production.yaml "$@"
