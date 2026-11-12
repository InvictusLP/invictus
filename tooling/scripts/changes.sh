#!/bin/sh
# Prints key=value lines naming what the files changed since the base commit touch, for CI to gate its checks on.
# Usage: tooling/scripts/changes.sh <base>. An empty or all-zero base (a first push) counts everything as changed.
set -e
base=${1:-}
case "$base" in
  '' | 0000000000000000000000000000000000000000) files=$(git ls-files) ;;
  *) files=$(git diff --name-only --no-renames "$base" HEAD) ;;
esac

# any <extended regex> [exclusion regex]: true when a changed file matches the first and not the second.
any() {
  if printf '%s\n' "$files" | grep -E "$1" | grep -Evq "${2:-^\$}"; then echo true; else echo false; fi
}

echo "code=$(any '.' '(\.md$|^\.github/ISSUE_TEMPLATE/)')"
echo "deps=$(any '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^tooling/scripts/check-(licenses|audit-ignores)\.mjs$')"
echo "contracts=$(any '^packages/contracts/')"
echo "compose=$(any '^(compose[^/]*|infra/compose/[^/]*)\.ya?ml$')"
echo "helm=$(any '^infra/helm/')"
# The apps whose image a change can alter: the app, any package (a workspace package can be any app's dependency), the
# lockfile and workspace settings, the build context rules and the entrypoint script. A JSON array, for a CI matrix.
images=
for app in web api worker indexer; do
  if [ "$(any "^(apps/$app/|packages/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|turbo\.json$|^package\.json$|\.dockerignore$|tooling/scripts/secrets-env\.sh$)" '\.md$|\.test\.tsx?$|/tests/')" = true ]; then
    images="$images${images:+,}\"$app\""
  fi
done
echo "images=[$images]"
