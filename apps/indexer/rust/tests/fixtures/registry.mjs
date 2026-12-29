import { writeFileSync } from 'node:fs';
import config from '../../../config.ts';
import { solanaRegistrySeed } from '../../../src/chains/solana/program-seed.ts';
import { buildRegistry } from '../../../src/engine/registry.ts';

const variants = {};
for (const { protocol, variant } of buildRegistry(config).pairs) {
  variants[`${protocol}/${variant.name}`] = {
    family: variant.family,
    singleton: Object.values(variant.sources).some((source) => source.poolOf !== undefined),
  };
}
writeFileSync(
  new URL('../../src/process/registry.json', import.meta.url),
  `${JSON.stringify({ variants, programs: solanaRegistrySeed.deployments }, null, 2)}\n`,
);
