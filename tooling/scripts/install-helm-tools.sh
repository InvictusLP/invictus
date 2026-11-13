#!/bin/sh
# Installs helm, kubeconform and kube-linter (Linux amd64) into the directory given (default ./.tools/bin), each
# release pinned by version and sha256. Used by CI; locally any copy on the PATH does.
set -eu
bin="${1:-.tools/bin}"
mkdir -p "$bin"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fetch() { # name url sha256 member
  curl -fsSL "$2" -o "$tmp/$1.tar.gz"
  echo "$3  $tmp/$1.tar.gz" | sha256sum -c - >/dev/null
  tar -xzf "$tmp/$1.tar.gz" -C "$tmp" "$4"
  install -m 0755 "$tmp/$4" "$bin/$1"
}
fetch helm https://get.helm.sh/helm-v4.3.1-linux-amd64.tar.gz \
  0403a88ae20913d11b10a2467b50087721fea7581736da6b9d3992f5357fe54b linux-amd64/helm
fetch kubeconform https://github.com/yannh/kubeconform/releases/download/v0.8.0/kubeconform-linux-amd64.tar.gz \
  9bc2bffbf71f261128533edaf912153948b7ff238f9a531ae6d34466ec287883 kubeconform
fetch kube-linter https://github.com/stackrox/kube-linter/releases/download/v0.8.3/kube-linter-linux.tar.gz \
  1a6d8419b11971372971fdbc22682b684ebfb7cf1c39591662d1b6ca736c41df kube-linter
