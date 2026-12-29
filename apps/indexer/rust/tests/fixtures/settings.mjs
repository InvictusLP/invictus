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
const registry = buildRegistry(config);
const chains = registry.chains.map(({ id, follow, finality, audit }) => {
  const spec = evmChains.find((s) => s.id === id);
  if (!spec || follow.kind !== 'range' || finality.kind !== 'depth') throw Error('unsupported chain');
  return {
    id,
    slug: spec.slug,
    evm: { ms: follow.coalesceMs, max: follow.maxSpan, bound: finality.forkBound, lag: audit.lag },
  };
});
chains.push({ id: solanaChain.id, slug: solanaChain.slug, evm: null });
for (const [name, rows] of [
  ['chains', chains],
  ['bounds', settings],
]) {
  writeFileSync(
    new URL(`../../src/process/${name}.txt`, import.meta.url),
    `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`,
  );
}
