#!/bin/sh
# Prints key=value lines naming what the files changed since the base commit touch, for CI to gate its checks on.
# Usage: tooling/scripts/changes.sh <base>. An empty or all-zero base (a first push) counts everything as changed.
set -e
base=${1:-}
case "$base" in
  '' | 0000000000000000000000000000000000000000) files=$(git ls-files) ;;
  *) files=$(git diff --name-only --no-renames "$base" HEAD) ;;
esac
files=$(printf '%s\n' "$files" | sed 's/^"//; s/"$//')

# any <extended regex> [exclusion regex]: true when a changed file matches the first and not the second.
any() {
  if printf '%s\n' "$files" | grep -E "$1" | grep -Evq "${2:-^\$}"; then echo true; else echo false; fi
}

RUST_FILES='(^|/)(Cargo\.(toml|lock)|rust-toolchain(\.toml)?|deny\.toml|\.?(rustfmt|clippy)\.toml|\.cargo/config(\.toml)?)$|\.rs$|^tooling/scripts/check-rust(\.test)?\.mjs$'
CRATES='^(apps|packages)/[^/]+/(rust/|.*\.lua$)|\.[sS][qQ][lL]$'
CONTRACTS='^packages/(protocols/(src/[^/]+/(abi|idl)/|tests/fixtures/)|schemas/(src/|scripts/|openapi\.json$))'
STORE='^packages/(data/src/live/scripts/|db/(bootstrap/|src/|tests/(index\.ts$|fixtures/)))'
FIXTURES='^apps/indexer/tests/(fixtures|sim)/|^packages/providers/tests/fixtures/jupiter-tokens-v2-search-solana\.json$'
GENERATORS='^apps/telegram/src/(api/client|delivery/telegram|env|server)\.ts$|^packages/transactions/src/.*\.ts$'
API='^apps/api/(tests/parity/|vitest\.parity\.config\.ts$)'
INDEXER='^apps/indexer/tests/integration/(database|fixtures)\.ts$'
WORKER='^apps/worker/(tests/integration/rust-parity\.test\.ts$|vitest\.config\.ts$)'
TEST_SETUP='^apps/(api|worker)/tests/(fakes/|integration/global-setup\.ts$)'
PARITY_SOURCES='(apps/(api|indexer)|packages/(chains|config|core|data|db|observability|protocols|providers|schemas|wallets))'
MANIFESTS="^($PARITY_SOURCES|apps/(telegram|worker)|packages/(transactions|typescript-config))/package\\.json$"
TOOLS='^(\.github/(workflows/ci\.yml|dependabot\.yml|actions/setup/action\.yml)|tooling/scripts/changes\.sh|turbo\.json|package\.json|pnpm-(lock|workspace)\.yaml|\.nvmrc)$'
CONTEXT='^(\.dockerignore|tooling/scripts/secrets-env\.sh|packages/db/bootstrap/(roles\.sql|logins\.mjs))$'
STACK='^infra/compose/((bootstrap|indexer)\.Dockerfile|(compose-base|local|rust)\.yaml|(certify|probe)\.sh|pg_hba\.conf|smoke\.mjs)$'
RUST_INPUTS="$RUST_FILES|$CRATES|$CONTRACTS|$STORE|$FIXTURES|$GENERATORS|$API|$INDEXER|$WORKER|$TEST_SETUP|$MANIFESTS|$TOOLS|$CONTEXT|$STACK"
echo "code=$(any '.' '(\.md$|^\.github/ISSUE_TEMPLATE/)')"
echo "node=$(any '.' "(\\.md$|^\\.github/ISSUE_TEMPLATE/|$RUST_FILES)")"
echo "rust=$(any "$RUST_INPUTS" '\.md$|^packages/(db|schemas)/src/.*\.test\.ts$')"
echo "parity=$(any "^$PARITY_SOURCES/(src/|tsconfig\\.json$)|^apps/indexer/config\\.ts$|^packages/(chains|protocols|schemas)/tests/|^packages/typescript-config/base\\.json$" '\.md$|\.test\.tsx?$')"
if [ -n "$base" ]; then
  echo "smoke=$(any "$CONTEXT|^infra/compose/|(^|/|\\.)Dockerfile(\\.dockerignore)?$" '\.md$')"
fi
echo "deps=$(any '(^|/)package\.json$|^pnpm-lock\.yaml$|^pnpm-workspace\.yaml$|^tooling/scripts/check-(licenses|audit-ignores)\.mjs$')"
echo "schemas=$(any '^packages/schemas/')"
echo "compose=$(any '^(compose[^/]*|infra/compose/[^/]*)\.ya?ml$')"
# The test suites a change can reach, a JSON array for a CI matrix: an app's own when it, any package or something every
# suite runs on changed, and `rest` for every other package. Turborepo then skips the packages a suite has no need to run.
suites=
if [ "$(any '.' "(\\.md$|^\\.github/ISSUE_TEMPLATE/|$RUST_FILES)")" = true ]; then
  for app in api worker indexer; do
    if [ "$(any "^(apps/$app/|packages/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|turbo\.json$|package\.json$|\.nvmrc$|infra/compose/|\.github/(workflows/ci\.yml$|actions/)|tooling/scripts/changes\.sh$)" "\\.md$|$RUST_FILES")" = true ]; then
      suites="$suites${suites:+,}\"$app\""
    fi
  done
  suites="$suites${suites:+,}\"rest\""
fi
echo "suites=[$suites]"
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
