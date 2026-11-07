#!/bin/sh
# Run from any directory; .env and secret files belong to the repository root.
set -eu
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .secrets
chmod 700 .secrets
# Sentry is optional. Create an empty source only when absent.
if [ ! -e .secrets/sentry_dsn ]; then
  (umask 022; set -C; : > .secrets/sentry_dsn)
fi
# Compose bind-mounts file secrets with host permissions. The deployment user owns this file;
# the private parent directory protects it on the host while node can read the mounted file.
chmod 644 .secrets/sentry_dsn
COMPOSE_FILE=compose.yaml:compose.production.yaml docker compose --profile apps up -d --wait "$@"
