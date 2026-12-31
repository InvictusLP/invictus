import { publishPoolDelta } from '@invictus/data';
import { createWarmUp } from '../../src/loops/warm-up/job.ts';
import { fixture } from './fixture.mjs';

const live = {
  run: async (script, keys, args) => {
    fixture(new URL('../src/intake/newer.lua', import.meta.url), script);
    fixture(
      new URL('fixtures/warm.json', import.meta.url),
      `${JSON.stringify(['EVAL', script, '1', ...keys, ...args], null, 2)}\n`,
    );
    return 1;
  },
};
await publishPoolDelta(live, 'local', '123', {
  writer: 'event',
  rev: '9007199254740993',
  fields: { sqrtPrice: '79228162514264337593543950336', tick: '0', liquidity: '1', feePpb: '500000' },
});
const marker = {
  command: async () => 'refilling:abc:1',
  run: async (script) => {
    fixture(new URL('../src/intake/marker.lua', import.meta.url), script);
    return 0;
  },
};
await createWarmUp({
  live: marker,
  env: 'local',
  settings: () => ({ batch: 1, concurrency: 1, max_pools: 5 }),
}).handler({}, { signal: new AbortController().signal });
