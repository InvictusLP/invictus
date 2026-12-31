import { writeFileSync } from 'node:fs';
import { evmChains, solanaChain } from '@invictus/chains';
import config from '../../../config.ts';
import { buildRegistry } from '../../../src/engine/registry.ts';
import { settingDefaults, settingSchemas } from '../../../src/settings.ts';

function fields(schema) {
  if (schema.shape) return Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, fields(v)]));
  const leaf = schema.unwrap?.() ?? schema;
  if (!Number.isSafeInteger(leaf.minValue) || !Number.isSafeInteger(leaf.maxValue)) throw Error('unknown setting');
  return [leaf.minValue, leaf.maxValue, schema.safeParse(undefined).data ?? null];
}

const settings = Object.entries(settingSchemas).map(([id, schema]) => ({
  id,
  fields: fields(schema),
  defaults: schema.parse(settingDefaults[id]),
}));
// The Rust stream owns these optional keys. The TypeScript poller has no stream.
const solana = settings.find((s) => s.id === 'indexer.solana');
for (const [name, bounds] of Object.entries({
  windowSlots: [1, 512, 64],
  windowRows: [1, 200_000, 50_000],
  finalityTimeoutMs: [1_000, 300_000, 60_000],
})) {
  solana.fields[name] = bounds;
  solana.defaults[name] = bounds[2];
}
const ether = { symbol: 'ETH', name: 'Ether', decimals: 18 };
// The coin each chain charges fees in. Only the Rust seed stores it.
const gas = {
  ETHEREUM: ether,
  BSC: { symbol: 'BNB', name: 'BNB', decimals: 18 },
  BASE: ether,
  ROBINHOOD: ether,
  ARC: { symbol: 'USDC', name: 'USD Coin', decimals: 18 },
  HYPEREVM: { symbol: 'HYPE', name: 'Hyperliquid', decimals: 18 },
  SOLANA: { symbol: 'SOL', name: 'Solana', decimals: 9 },
};
const registry = buildRegistry(config);
const chains = registry.chains.map(({ id, follow, finality, audit }) => {
  const spec = evmChains.find((s) => s.id === id);
  if (!spec || follow.kind !== 'range' || finality.kind !== 'depth') throw Error('unsupported chain');
  return {
    id,
    slug: spec.slug,
    gas: gas[spec.slug],
    evm: { ms: follow.coalesceMs, max: follow.maxSpan, bound: finality.forkBound, lag: audit.lag },
  };
});
chains.push({ id: solanaChain.id, slug: solanaChain.slug, gas: gas[solanaChain.slug], evm: null });
// Only the Rust indexer reads wallet positions.
settings.push({
  id: 'indexer.positions',
  fields: {
    pollMs: [1_000, 600_000, 10_000],
    refreshMs: [10_000, 86_400_000, 300_000],
    wallets: [1, 1_000, 100],
    maxPerWallet: [1, 2_000, 200],
  },
  defaults: { pollMs: 10_000, refreshMs: 300_000, wallets: 100, maxPerWallet: 200 },
});
for (const [name, rows] of [
  ['chains', chains],
  ['bounds', settings],
]) {
  writeFileSync(
    new URL(`../../src/process/${name}.txt`, import.meta.url),
    `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`,
  );
}
