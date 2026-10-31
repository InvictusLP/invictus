#!/bin/sh
# Prints key=value lines naming what the files changed since the base commit touch, for CI to gate its checks on.
# Usage: scripts/changes.sh <base>. An empty or all-zero base (a first push) counts everything as changed.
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
echo "deps=$(any '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^scripts/check-(licenses|audit-ignores)\.mjs$|^\.github/workflows/deps\.yml$')"
echo "contracts=$(any '^packages/contracts/')"
echo "compose=$(any '^compose[^/]*\.yaml$')"
