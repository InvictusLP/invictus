#!/bin/sh
# release.sh <version>: cut a release when its milestone is closed. Tags origin/main as v<version> (annotated) and
# publishes the GitHub release with notes generated from the merged pull requests' labels (.github/release.yml).
# A version below 1.0.0 is marked a pre-release. Refuses an open milestone, an existing tag or a malformed version.
set -eu
version=${1:?usage: release.sh <major.minor.patch>}
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "not a version: $version" >&2; exit 1; }
tag="v$version"
cd "$(dirname "$0")/../.."
git fetch -q origin main --tags
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then echo "$tag exists" >&2; exit 1; fi
milestone=$(gh api 'repos/{owner}/{repo}/milestones?state=all&per_page=100' \
  --jq ".[] | select(.title | startswith(\"$tag \")) | \"\(.title)\t\(.state)\t\(.open_issues)\"")
[ -n "$milestone" ] || { echo "no milestone named $tag ..." >&2; exit 1; }
title=$(printf '%s' "$milestone" | cut -f1)
[ "$(printf '%s' "$milestone" | cut -f2)" = closed ] || { echo "milestone $title is still open" >&2; exit 1; }
pre=; case "$version" in 0.*) pre=--prerelease ;; esac
git tag -a "$tag" -m "$title" origin/main
git push origin "$tag"
gh release create "$tag" --verify-tag --title "$title" --generate-notes $pre
