#!/bin/sh
# gitleaks from PATH, else its container image pinned by digest (ADR-0021).
set -e
if command -v gitleaks >/dev/null 2>&1; then exec gitleaks "$@"; fi
exec docker run --rm -v "$PWD:/repo" -w /repo --user "$(id -u):$(id -g)" -e HOME=/tmp \
  ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f "$@"
