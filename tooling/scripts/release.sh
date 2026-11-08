#!/bin/sh
# release.sh <version>: cut a release when its milestone is closed. Tags origin/main as v<version> (annotated) and
# publishes the GitHub release with notes generated from the merged pull requests' labels (.github/release.yml).
# A version below 1.0.0 is marked a pre-release. Refuses an open milestone, an unrelated tag or a malformed version.
# Failed attempts keep a local receipt in the Git directory; rerun the same command to resume safely.
set -eu
version=${1:?usage: release.sh <major.minor.patch>}
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "not a version: $version" >&2; exit 1; }
tag="v$version"
cd "$(dirname "$0")/../.."
git fetch -q origin main --tags
receipt=$(git rev-parse --git-path "release-$tag")
if [ -f "$receipt" ]; then
  # Main may have advanced since this attempt. Never change its recorded target.
  IFS=' ' read -r recorded_oid target < "$receipt"
  [ "$(cat "$receipt")" = "$recorded_oid $target" ] &&
    [ "$(git rev-parse --verify "$target^{commit}")" = "$target" ] || {
      echo "$tag has an invalid release receipt" >&2; exit 1;
    }
else
  target=$(git rev-parse 'origin/main^{commit}')
fi
resume=false
if tag_oid=$(git rev-parse -q --verify "refs/tags/$tag"); then
  # Only the exact annotated tag recorded by this checkout may be resumed.
  [ -f "$receipt" ] && [ "$(cat "$receipt")" = "$tag_oid $target" ] &&
    [ "$(git rev-parse "$tag^{commit}")" = "$target" ] || {
      echo "$tag exists and is not this failed attempt" >&2; exit 1;
    }
  remote=$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}")
  [ "$(printf '%s\n' "$remote" | awk -v ref="refs/tags/$tag" '$2 == ref {print $1}')" = "$tag_oid" ] &&
    [ "$(printf '%s\n' "$remote" | awk -v ref="refs/tags/$tag^{}" '$2 == ref {print $1}')" = "$target" ] || {
      echo "$tag remote tag does not match this failed attempt" >&2; exit 1;
    }
  # A failed request can still have published the release. API errors must stop recovery.
  release=$(gh api --paginate 'repos/{owner}/{repo}/releases?per_page=100' \
    --jq ".[] | select(.tag_name == \"$tag\") | .id")
  if [ -n "$release" ]; then
    rm -f "$receipt"
    echo "$tag release already exists"
    exit 0
  fi
  resume=true
fi
milestone=$(gh api --paginate 'repos/{owner}/{repo}/milestones?state=all&per_page=100' \
  --jq ".[] | select(.title | startswith(\"$tag \")) | \"\(.title)\t\(.state)\t\(.open_issues)\"")
[ -n "$milestone" ] || { echo "no milestone named $tag ..." >&2; exit 1; }
title=$(printf '%s' "$milestone" | cut -f1)
[ "$(printf '%s' "$milestone" | cut -f2)" = closed ] || { echo "milestone $title is still open" >&2; exit 1; }
pre=; case "$version" in 0.*) pre=--prerelease ;; esac
if [ "$resume" = false ]; then
  git tag -a "$tag" -m "$title" "$target"
  # Write before pushing: even a failed push may have reached the remote.
  if ! printf '%s %s\n' "$(git rev-parse "refs/tags/$tag")" "$target" > "$receipt"; then
    git tag -d "$tag"
    exit 1
  fi
  if ! git push origin "$tag"; then
    git tag -d "$tag"
    echo "push failed; rerun $0 $version to retry (receipt retained)" >&2
    exit 1
  fi
fi
if ! gh release create "$tag" --verify-tag --title "$title" --generate-notes $pre; then
  echo "release creation failed; rerun $0 $version to verify and resume this attempt" >&2
  exit 1
fi
rm -f "$receipt"
