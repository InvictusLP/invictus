import { antiEntropyOnce } from '../../src/loops/anti-entropy/run.ts';
import { fixture } from './fixture.mjs';

const rows = [];
for (const second of ['501', '502', null]) {
  const events = [];
  const checks = [];
  const marks = ['501', second];
  const live = {
    async command(args) {
      events.push(args);
      return args[0] === 'HGET' ? marks.shift() : ['1', '2'];
    },
    async run(script, keys, args) {
      fixture(new URL('../src/intake/cache/fields.lua', import.meta.url), script);
      events.push(['EVAL', script, String(keys.length), ...keys, ...args]);
      return [[null, '0', '320']];
    },
    async pipeline(calls) {
      return calls.map(({ script, keys, args }) => {
        events.push(['EVAL', script, String(keys.length), ...keys, ...args]);
        return 1;
      });
    },
  };
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const result = await antiEntropyOnce({
    env: 'local',
    live,
    chain: 'eip155:8453',
    level: 'warm',
    signal: new AbortController().signal,
    offset: 0,
    batch: 500,
    now: () => 1000 + rows.length * 300000,
    targets: async () => [
      {
        pool_id: '1',
        deployment_id: 1,
        protocol: 'uniswap',
        variant: 'v3',
        pool_ref: word(1).slice(24),
        token0: '11'.repeat(20),
        token1: '22'.repeat(20),
      },
    ],
    readAt: async (calls, block) => {
      if (calls.length !== 2 || block !== 501) throw new Error('unexpected read');
      return [[1n << 96n, 0, 0, 1, 1, 0, 1], [321]].map((words) => ({
        ok: true,
        data: '0x' + words.map(word).join(''),
      }));
    },
    record: async (check, mismatches) => {
      checks.push({ check, mismatches });
    },
  });
  rows.push({ second, events, checks, result });
}
if (rows[0].checks.length !== 1) throw new Error('no check');
fixture(new URL('fixtures/entropy.json', import.meta.url), JSON.stringify(rows));
