import { readFileSync, writeFileSync } from 'node:fs';

// Only calls whose IDL identifies the pool directly. The CLMM router names
// its hops in remaining_accounts, so resolve its pools from the swap logs.
const rows = [];
for (const [name, path] of [
  ['Dlmm', 'meteora/idl/dlmm'],
  ['Damm', 'meteora/idl/damm-v2'],
  ['Clmm', 'raydium/idl/clmm'],
  ['Cpmm', 'raydium/idl/cpmm'],
  ['PumpSwap', '../rust/src/pump/idl'],
]) {
  const idl = JSON.parse(readFileSync(new URL(`../../../../../packages/protocols/src/${path}.json`, import.meta.url)));
  for (const ix of idl.instructions) {
    const swap = /^(swap|buy|sell)/.test(ix.name);
    if (!swap && !/^(initialize.*(lb_pair2?|pool.*)|initialize|initialize_with_permission|create.*pool)$/.test(ix.name))
      continue;
    const index = ix.accounts.findIndex((a) => ['pool', 'pool_state', 'lb_pair'].includes(a.name ?? a));
    const kind = index >= 0 ? `Pool(${index}, ${swap})` : 'Router';
    if (index < 0 && ix.name !== 'swap_router_base_in') throw Error(ix.name);
    rows.push(`        // ${ix.name}\n        (${name}, [${ix.discriminator.join(', ')}]) => ${kind},`);
  }
}
writeFileSync(
  new URL('../../src/solana/instructions.rs', import.meta.url),
  `// Generated from the pinned program IDLs by tests/fixtures/instructions.mjs.
use invictus_protocols::Variant::{self, *};

pub(super) enum Call {
    Pool(usize, bool),
    Router,
}
pub(super) fn call(variant: Variant, bytes: &[u8]) -> Option<Call> {
    use Call::*;
    Some(match (variant, bytes.get(..8)?) {
${rows.join('\n')}
        _ => return None,
    })
}
`,
);
