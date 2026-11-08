#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .secrets
chmod 700 .secrets
# Sentry is optional. Create an empty source only when absent, mode 644 so the container's node user can read the mounted
# file (the private parent directory keeps other host users out). An existing file is left as its owner made it.
if [ ! -e .secrets/sentry_dsn ]; then
  (umask 022; set -C; : > .secrets/sentry_dsn)
fi
COMPOSE_FILE=compose.yaml:compose.production.yaml docker compose --profile apps up -d --wait "$@"
