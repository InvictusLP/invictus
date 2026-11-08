#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
# A directory this script makes is private to its user; one that already exists (for instance root-owned, mode 700, for
# an operator who may only run Docker) is the deployment's own and is left as it is.
[ -d .secrets ] || mkdir .secrets
# Sentry is optional: where this user can write the directory and no DSN file exists, make an empty one, mode 644 so the
# container's node user can read the mounted file. Elsewhere the deployment provides the file, empty or not, and a
# missing one stops `up` and names the secret.
if [ -w .secrets ] && [ ! -e .secrets/sentry_dsn ]; then
  (umask 022; set -C; : > .secrets/sentry_dsn)
fi
COMPOSE_FILE=compose.yaml:infra/compose/production.yaml docker compose --profile apps up -d --wait "$@"
