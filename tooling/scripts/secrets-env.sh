#!/bin/sh
# Entrypoint of the images that hold secrets. Each file mounted under /run/secrets becomes the environment variable of
# its upper-cased name (database_url -> DATABASE_URL), so a read-only container takes secrets as files while the
# process reads them as it always does. Without such files (local development) it only starts the command.
set -eu
for file in /run/secrets/*; do
  [ -f "$file" ] || continue
  name=$(basename "$file" | tr 'a-z' 'A-Z')
  value=$(cat "$file") || { echo "Cannot read secret file: $name" >&2; exit 1; }
  export "$name=$value"
  unset value
done
exec "$@"
