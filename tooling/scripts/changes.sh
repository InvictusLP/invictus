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

RUST_FILES='(^|/)(Cargo\.(toml|lock)|rust-toolchain\.toml|deny\.toml)$|\.rs$|^tooling/scripts/check-rust(\.test)?\.mjs$'
PROTOCOL_ABI_IDL='^packages/protocols/src/[^/]+/(abi|idl)/.*\.json$'
SOLANA_REPLAY_FIXTURES='^packages/protocols/tests/fixtures/(meteora-(damm|dlmm)|raydium-(clmm|cpmm))-swaps\.json$'
CARBON_INPUTS='^packages/protocols/(rust/(Cargo\.toml|decoder\.sha256|regenerate\.sh|src/.*\.rs)|tests/solana-idl\.ts|src/(meteora/idl/(dlmm|damm-v2)|raydium/idl/(clmm|cpmm))\.json)$'
echo "code=$(any '.' '(\.md$|^\.github/ISSUE_TEMPLATE/)')"
echo "node=$(any '.' "(\\.md$|^\\.github/ISSUE_TEMPLATE/|$RUST_FILES)")"
carbon=false
if [ -f packages/protocols/rust/Cargo.toml ]; then
  carbon=$(any "$CARBON_INPUTS|^\.github/(workflows/ci\.yml|actions/setup/action\.yml)$|^\.nvmrc$|^rust-toolchain\.toml$|^tooling/scripts/changes\.sh$")
fi
echo "carbon=$carbon"
if [ "$carbon" = true ]; then
  echo 'rust=true'
else
  echo "rust=$(any "$RUST_FILES|$PROTOCOL_ABI_IDL|$SOLANA_REPLAY_FIXTURES|^\.github/(workflows/ci\.yml|dependabot\.yml)$|^tooling/scripts/changes\.sh$|^turbo\.json$")"
fi
echo "deps=$(any '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^tooling/scripts/check-(licenses|audit-ignores)\.mjs$')"
echo "schemas=$(any '^packages/schemas/')"
echo "compose=$(any '^(compose[^/]*|infra/compose/[^/]*)\.ya?ml$')"
# The apps whose image a change can alter: the app, any package (a workspace package can be any app's dependency), the
# lockfile and workspace settings, the build context rules and the entrypoint script. A JSON array, for a CI matrix.
images=
for app in web api worker indexer telegram; do
  if [ "$(any "^(apps/$app/|packages/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|turbo\.json$|^package\.json$|\.dockerignore$|tooling/scripts/secrets-env\.sh$)" '\.md$|\.test\.tsx?$|/tests/')" = true ]; then
    images="$images${images:+,}\"$app\""
  fi
done
echo "images=[$images]"
# The apps whose image changes in what code does not cover: its Dockerfile, and what goes into every image (the
# lockfile, workspace settings, build context rules, the entrypoint script). Main builds only these per push; code is
# proven by the checks, and a tag or the weekly run builds every image.
docker=
for app in web api worker indexer telegram; do
  if [ "$(any "^(apps/$app/Dockerfile$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.dockerignore$|tooling/scripts/secrets-env\.sh$)")" = true ]; then
    docker="$docker${docker:+,}\"$app\""
  fi
done
echo "docker=[$docker]"
