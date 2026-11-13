#!/bin/sh
# Renders the chart with each environment's values (and the stand-in digests of ci/lint-values.yaml), then lints and
# validates what it renders: helm lint, kubeconform in strict mode against the Kubernetes schemas, and kube-linter.
# Needs helm, kubeconform and kube-linter on the PATH, and the network for kubeconform's schemas. No cluster is used.
set -eu
chart="$(dirname "$0")/../../infra/helm/invictus"
kubernetes_version="${KUBERNETES_VERSION:-1.33.0}"
for tool in helm kubeconform kube-linter; do
  command -v "$tool" >/dev/null || { echo "check:helm needs $tool on the PATH" >&2; exit 1; }
done
dir="$(mktemp -d)"
out="$dir/rendered.yaml" # kubeconform reads only files with a YAML extension
trap 'rm -rf "$dir"' EXIT
for environment in values.yaml values-staging.yaml values-production.yaml; do
  echo "== $environment"
  helm lint "$chart" -f "$chart/$environment" -f "$chart/ci/lint-values.yaml" --strict
  helm template check "$chart" -f "$chart/$environment" -f "$chart/ci/lint-values.yaml" > "$out"
  kubeconform -strict -summary -schema-location default -schema-location "https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json" -kubernetes-version "$kubernetes_version" "$out"
  kube-linter lint "$out"
done

# What the chart must keep: one indexer Deployment per chain (one lease each), one worker Deployment per role group,
# the signer absent until it exists, no unpinned image, and a refusal to render without a digest.
chart_values="-f $chart/values-production.yaml -f $chart/ci/lint-values.yaml"
# shellcheck disable=SC2086
helm template check "$chart" $chart_values > "$out"
count() { grep -c "$1" "$out" || true; }
chains="$(grep -c '^    - { name: ' "$chart/values.yaml" || true)"
[ "$(count '^  name: check-indexer-')" -ge 1 ] || { echo "no indexer Deployment rendered" >&2; exit 1; }
[ "$(grep -c '^kind: Deployment' "$out")" -eq "$((chains + 3 + 2))" ] || { echo "Deployment count is not chains + worker groups + api + web" >&2; exit 1; }
! grep -q 'name: check-signer' "$out" || { echo "a signer is rendered before it exists" >&2; exit 1; }
! grep -E '^\s+image: ' "$out" | grep -v '@sha256:' || { echo "an image is not pinned by digest" >&2; exit 1; }
if helm template check "$chart" -f "$chart/values-production.yaml" >/dev/null 2>&1; then
  echo "the chart rendered without digests" >&2
  exit 1
fi
echo "== render assertions ok"
