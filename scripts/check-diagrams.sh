#!/bin/sh
# Renders every Mermaid source, so a diagram that does not parse fails (ADR-0160). mmdc 11.4.2 from PATH, else its
# container image pinned by digest. The rendered files are thrown away; the sources are what the repository keeps.
set -e
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
local=false
if command -v mmdc >/dev/null 2>&1 && [ "$(mmdc --version)" = "11.4.2" ]; then local=true; fi
for file in docs/design/diagrams/*.mmd; do
  name=$(basename "$file" .mmd)
  if $local; then
    mmdc --quiet -i "$file" -o "$out/$name.svg"
  else
    docker run --rm -v "$PWD:/repo:ro" -v "$out:/out" --user "$(id -u):$(id -g)" \
      minlag/mermaid-cli:11.4.2@sha256:99c983b3ab4e14033f2880bc1b9de17e5090b4515dabd63fe9cf8c0ae6130956 \
      --quiet -i "/repo/$file" -o "/out/$name.svg"
  fi
  echo "rendered $file"
done
