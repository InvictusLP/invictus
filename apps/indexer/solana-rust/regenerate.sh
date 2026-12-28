#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")" && pwd)
if [[ ${1:-} == "--fingerprints" ]]; then
  cd "$root"
  sha256sum --strict --check decoder.sha256
  exit 0
fi

carbon=${1:?path to the built Carbon source checkout}
mode=${2:-}
if [[ -n "$mode" && "$mode" != "--check" ]]; then
  exit 2
fi
pin=e901103c93833c9c79407cb4321561e30796ad51
if [[ $(git -C "$carbon" rev-parse HEAD) != "$pin" ]] ||
   [[ -n $(git -C "$carbon" status --porcelain --untracked-files=no) ]]; then
  >&2 echo "Carbon must be a clean checkout at $pin"
  exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/generated"
(cd "$root" && sha256sum regenerate.sh ../../../packages/protocols/tests/solana-idl.ts) > "$scratch/decoder.sha256"

render() {
  local idl=$1 variant=$2 event=$3 output=$4 name=$5
  node "$carbon/packages/cli/dist/cli.js" parse --idl "$root/../../../packages/protocols/src/$idl.json" --out-dir "$scratch/$variant"
  # Only the standalone event decoder and its types are needed for this replay.
  sed '/^#\[cfg_attr(feature = "serde"/d' "$scratch/$variant/src/events/$event.rs" > "$scratch/generated/$output.rs"
  sed -n "/^pub const PROGRAM_ID: Pubkey =/{N;s/PROGRAM_ID/$variant/;p;}" "$scratch/$variant/src/lib.rs" \
    >> "$scratch/generated/programs.rs"
  grep -q "^pub const $variant:" "$scratch/generated/programs.rs"
  node --input-type=module - "$root/../../../packages/protocols" "$idl" "$name" "$variant" >> "$scratch/generated/programs.rs" <<'JS'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [, , root, idl, name, variant] = process.argv;
const { idlEventLayout } = await import(pathToFileURL(`${root}/tests/solana-idl.ts`));
const { byteSize } = idlEventLayout(JSON.parse(readFileSync(`${root}/src/${idl}.json`, 'utf8')), name);
console.log(`pub const ${variant}_SIZE: usize = ${byteSize};`);
JS
  (cd "$root" && sha256sum "../../../packages/protocols/src/$idl.json") >> "$scratch/decoder.sha256"
}

printf '%s\n' '//! Program IDs from the Carbon-generated entry points.' 'use solana_pubkey::Pubkey;' \
  > "$scratch/generated/programs.rs"
render meteora/idl/dlmm DLMM swap2_evt dlmm Swap2Evt
render meteora/idl/damm-v2 DAMM evt_swap2 damm EvtSwap2
render raydium/idl/clmm CLMM swap_event clmm SwapEvent
render raydium/idl/cpmm CPMM swap_event cpmm SwapEvent
for file in swap_parameters2 swap_result2; do
  sed '/^#\[cfg_attr(feature = "serde"/d' "$scratch/DAMM/src/types/$file.rs" > "$scratch/generated/$file.rs"
done
rustfmt --edition 2024 "$scratch"/generated/*.rs
(cd "$scratch" && sha256sum generated/*.rs | sed 's|  generated/|  src/generated/|') >> "$scratch/decoder.sha256"

if [[ "$mode" == "--check" ]]; then
  diff -ru "$root/src/generated" "$scratch/generated"
  diff -u "$root/decoder.sha256" "$scratch/decoder.sha256"
else
  cp "$scratch"/generated/*.rs "$root/src/generated/"
  cp "$scratch/decoder.sha256" "$root/decoder.sha256"
fi
