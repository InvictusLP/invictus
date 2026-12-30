import { refreshOnce } from '../../src/loops/refresh/run.ts';
import { settingDefaults } from '../../src/settings.ts';
import { fixture } from './fixture.mjs';

const events = [];
const due = [
  '1|active-liquidity',
  '999',
  '1|balances',
  '1000',
  '1|fee-growth',
  '1001',
  '1|unknown',
  '1002',
  '0|missing',
  '1003',
];
let run = 0;
const live = {
  async run(script, keys, args) {
    const name = ['take', 'done', 'fail', 'fail'][run++];
    fixture(new URL(`../src/intake/cache/${name}.lua`, import.meta.url), script);
    events.push(['EVAL', script, String(keys.length), ...keys, ...args]);
    return name === 'take' ? due : name === 'done' ? 3 : [1, 1];
  },
  async command(args) {
    events.push(args);
    return 0;
  },
  async pipeline(calls) {
    return calls.map(({ keys, args, script }) => {
      events.push(['EVAL', script, String(keys.length), ...keys, ...args]);
      return 1;
    });
  },
};
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const answers = [[1n << 96n, 0, 0, 1, 1, 0, 1], [321], [1n << 200n], [0], [99], [101]].map(
  (words) => '0x' + words.map(word).join(''),
);
let requests;
const report = await refreshOnce({
  live,
  env: 'local',
  chain: 'eip155:8453',
  now: () => 1000,
  settings: settingDefaults['worker.refresh'],
  targets: async () => [
    {
      pool_id: '1',
      protocol: 'uniswap',
      variant: 'v3',
      pool_ref: word(1).slice(24),
      token0: '11'.repeat(20),
      token1: '22'.repeat(20),
    },
  ],
  read: async (calls) => {
    requests = calls;
    return { block: 501, results: answers.map((data) => ({ ok: true, data })) };
  },
});
if (report.published !== 1 || report.failed !== 2) throw new Error('invalid fixture');
fixture(new URL('fixtures/refresh.json', import.meta.url), JSON.stringify({ events, due, requests, answers, report }));
