#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .secrets
# Sentry is optional. Create an empty source only when absent; existing files may be read-only.
# The empty file must be readable by the image's node user even when deployment runs as root.
if [ ! -e .secrets/sentry_dsn ]; then
  (umask 022; set -C; : > .secrets/sentry_dsn)
fi
COMPOSE_FILE=compose.yaml:compose.production.yaml docker compose --profile apps up -d --wait "$@"
