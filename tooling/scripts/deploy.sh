#!/bin/sh
# deploy.sh [--dry-run] <digests-file> | deploy.sh [--dry-run] --rollback
# Promotes images to this server's Compose stack by digest. The file holds lines `INVICTUS_<APP>_DIGEST=sha256:<hex>`
# (api, worker, indexer, web), as CI prints them. Every digest must carry the signature CI's `main` workflow made
# (cosign, keyless); an unsigned or foreign one stops the deploy before anything changes. The digests it replaces are kept
# in .deploy-previous (mode 600), so `--rollback` returns to them after the same check. `--dry-run` verifies and shows
# the change, and writes nothing. Run from any directory; .env belongs to the repository root.
set -eu
# The cosign image, pinned by digest (v3.1.4).
cosign_image=ghcr.io/sigstore/cosign/cosign@sha256:0f06154836d2de34f887a5c273506d52ca43edaa1d9e53e6510fa78a48f69c2d
repo=${DEPLOY_REPO:-frzxw/invictus-app}
issuer=https://token.actions.githubusercontent.com
identity="https://github.com/$repo/.github/workflows/ci.yml@refs/heads/main"
# COSIGN and DEPLOY_UP replace the verifier and the start command; the tests use them, a deploy does not.
here=$(cd "$(dirname "$0")" && pwd)
root=${DEPLOY_ROOT:-$here/../..}

dry=false
rollback=false
source=
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=true ;;
    --rollback) rollback=true ;;
    -*) echo "unknown option: $arg" >&2; exit 2 ;;
    *) [ -z "$source" ] || { echo "one digests file only" >&2; exit 2; }; source=$arg ;;
  esac
done
# Exactly one of a digests file and --rollback.
if [ "$rollback" = true ] && [ -n "$source" ]; then usage=1; elif [ "$rollback" = false ] && [ -z "$source" ]; then usage=1; else usage=0; fi
if [ "$usage" = 1 ]; then
  echo "usage: deploy.sh [--dry-run] <digests-file> | deploy.sh [--dry-run] --rollback" >&2
  exit 2
fi
cd "$root"
umask 077
env_file=.env
previous=.deploy-previous
[ -f "$env_file" ] || { echo "$env_file is missing: the server's configuration" >&2; exit 1; }

# Only the four digest variables, each a full sha256: nothing else of the file is read as a digest.
digests_of() { grep -E '^INVICTUS_(API|WORKER|INDEXER|WEB)_DIGEST=sha256:[0-9a-f]{64}$' "$1" || true; }
if [ "$rollback" = true ]; then
  [ -f "$previous" ] || { echo "nothing to roll back to: $previous does not exist" >&2; exit 1; }
  source=$previous
fi
new=$(digests_of "$source")
if [ -z "$new" ] || [ "$(grep -Ec '^[^#[:space:]]' "$source")" != "$(printf '%s\n' "$new" | wc -l)" ]; then
  echo "$source must hold only INVICTUS_{API,WORKER,INDEXER,WEB}_DIGEST=sha256:<64 hex> lines, at least one" >&2
  exit 1
fi

cosign() {
  if [ -n "${COSIGN:-}" ]; then
    "$COSIGN" "$@"
  elif [ -d "${DOCKER_CONFIG:-$HOME/.docker}" ]; then
    docker run --rm -e DOCKER_CONFIG=/docker-config -v "${DOCKER_CONFIG:-$HOME/.docker}:/docker-config:ro" "$cosign_image" "$@"
  else
    docker run --rm "$cosign_image" "$@"
  fi
}
printf '%s\n' "$new" | while IFS='=' read -r name digest; do
  app=$(printf '%s' "$name" | sed -E 's/^INVICTUS_(.*)_DIGEST$/\1/' | tr '[:upper:]' '[:lower:]')
  image="ghcr.io/${repo%%/*}/invictus-app-$app@$digest"
  cosign verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$image" >/dev/null ||
    { echo "refused: $image has no signature from $identity" >&2; exit 1; }
  echo "verified $image"
done

old=$(digests_of "$env_file")
printf '%s\n' "$new" | while IFS='=' read -r name digest; do
  was=$(printf '%s\n' "$old" | sed -n "s/^$name=//p")
  echo "$name: ${was:-unset} -> $digest"
done
if [ "$dry" = true ]; then echo "dry run: nothing changed"; exit 0; fi

# Keep what is replaced, then write the new digests into .env in one move.
tmp=$(mktemp "$env_file.XXXXXX")
trap 'rm -f "$tmp"' EXIT
[ -z "$old" ] || printf '%s\n' "$old" > "$previous.new"
{ grep -Ev "^($(printf '%s\n' "$new" | sed 's/=.*//' | paste -sd'|'))=" "$env_file" || true; printf '%s\n' "$new"; } > "$tmp"
[ ! -f "$previous.new" ] || mv "$previous.new" "$previous"
mv "$tmp" "$env_file"
if [ -n "${DEPLOY_UP:-}" ]; then up="$DEPLOY_UP"; else up="$here/production-up.sh"; fi
sh "$up" || {
  echo "start failed: run $0 --rollback to return to the digests before this deploy" >&2
  exit 1
}
