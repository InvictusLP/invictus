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
