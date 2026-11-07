#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .secrets
# Sentry is optional. Append creates an empty source when absent and preserves an existing DSN.
# The empty file must be readable by the image's node user even when deployment runs as root.
(umask 022; : >> .secrets/sentry_dsn)
COMPOSE_FILE=compose.yaml:compose.production.yaml docker compose --profile apps up -d --wait "$@"
