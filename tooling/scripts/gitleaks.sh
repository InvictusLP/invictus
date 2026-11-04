#!/bin/sh
# gitleaks from PATH, else its container image pinned by digest.
set -e
if command -v gitleaks >/dev/null 2>&1; then exec gitleaks "$@"; fi
image=ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
# The work tree and the git common dir are mounted at their own absolute paths: in a linked worktree `.git` is a file
# pointing into the common dir, which lies outside the work tree.
common=$(git rev-parse --path-format=absolute --git-common-dir)
container() {
  docker run --rm -v "$PWD:$PWD" -v "$common:$common" -w "$PWD" --user "$(id -u):$(id -g)" -e HOME=/tmp -e GIT_INDEX_FILE "$@"
}
# gitleaks exits 0 when it cannot read a repository ("0 commits scanned"), so prove the repository is visible first.
container --entrypoint git "$image" rev-parse --git-dir >/dev/null
container "$image" "$@"
