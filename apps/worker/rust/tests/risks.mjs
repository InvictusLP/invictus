import { chainIdOf } from '@invictus/core';
import { refreshPoolLocks } from '../../src/loops/provider-refresh/pools.ts';
import { refreshProvider } from '../../src/loops/provider-refresh/run.ts';
import { settingDefaults } from '../../src/settings.ts';
import { fixture } from './fixture.mjs';

const hex = '11'.repeat(20);
const evm = '0x' + hex;
const sol = '1'.repeat(32);
const now = Date.UTC(2025, 1, 10, 12);
const settings = settingDefaults['worker.provider_refresh'];
const go = (fields, key = evm) => ({ code: 1, message: 'ok', result: { [key]: fields } });
const gecko = (attrs) => ({ data: { attributes: attrs } });
const simulation = {
  simulationSuccess: true,
  honeypotResult: { isHoneypot: true },
  simulationResult: { buyTax: 0.010001, sellTax: 2.004 },
};
const goFields = {
  is_honeypot: '1',
  cannot_buy: '0',
  is_open_source: '1',
  is_proxy: '1',
  is_mintable: '0',
  hidden_owner: '1',
  transfer_pausable: '',
  holder_count: '17',
  holders: [{ percent: '0.123456789' }, { percent: '0.000000009' }],
  buy_tax: '0.0051234',
  sell_tax: '0',
};
const info = gecko({ is_honeypot: true, holders: { count: 12, distribution_percentage: { top_10: '1.7654' } } });
const cases = [];
const scopes = {};
for (const [provider, slug, body, status = 200, attempts = 0, pool = false] of [
  ['honeypot', 'base', simulation],
  ['honeypot', 'bsc', { simulationSuccess: false }],
  ['honeypot', 'ethereum', { ...simulation, simulationResult: { buyTax: 101, sellTax: 1 } }],
  ['goplus', 'base', go(goFields)],
  ['goplus', 'arc', go(goFields)],
  ['goplus', 'robinhood', go({ is_open_source: '0' })],
  [
    'goplus',
    'solana',
    go(
      {
        mintable: { status: '1' },
        freezable: { status: '0' },
        balance_mutable_authority: { status: '1' },
        transfer_hook: [],
        transfer_fee: { one: true },
      },
      sol,
    ),
  ],
  ['goplus', 'base', go({ is_proxy: '2' })],
  ['goplus', 'base', go({}, 'other')],
  ['goplus', 'base', {}, 500, 2],
  ['goplus', 'base', {}, 502, 4],
  ['goplus', 'base', {}, 502, 32767],
  ['goplus', 'base', {}, 429],
  ['geckoterminal', 'ethereum', info],
  ['geckoterminal', 'hyperevm', info],
  ['geckoterminal', 'arc', gecko({ is_honeypot: 'unknown' })],
  ['geckoterminal', 'base', gecko({ locked_liquidity_percentage: '42.12345678' }), 200, 0, true],
  ['geckoterminal', 'base', gecko({ locked_liquidity_percentage: null }), 200, 0, true],
  ['geckoterminal', 'base', {}, 500, 0, true],
  ['geckoterminal', 'base', {}, 503, 0, true],
  ['goplus', 'base', go(goFields), 200, 21],
]) {
  const caip2 = chainIdOf(slug);
  const address = slug === 'solana' ? '00'.repeat(32) : hex;
  const target = {
    caip2,
    vm: slug === 'solana' ? 'svm' : 'evm',
    address,
    pool_ref: address,
    token_id: '9',
    pool_id: '9',
    attempts,
  };
  const rows = [];
  let url;
  let scope;
  const report = await (pool ? refreshPoolLocks : refreshProvider)({
    provider,
    settings,
    now: () => now,
    signal: new AbortController().signal,
    targets: async (q) => {
      scope = q;
      return [target];
    },
    write: async (result) => {
      rows.push(...result);
    },
    budget: {
      state: async () => ({
        monthCap: 500,
        reserve: 0,
        stopShare: 0.9,
        usedBeforeToday: 0,
        usedToday: 0,
        daysLeft: 19,
      }),
      record: async () => {},
    },
    fetchDeps: {
      now: () => now / 1000,
      fetch: async (u) => {
        url = u;
        return { status, body: Buffer.from(JSON.stringify(body)) };
      },
    },
  });
  scopes[pool ? 'pool' : provider] = { chains: scope.caip2, after: scope.after ?? {} };
  for (const row of rows) {
    row.checkedAt = row.checkedAt.getTime();
    if (row.retryAt) row.retryAt = row.retryAt.getTime();
  }
  if (report.cost !== 1) throw Error('unexpected call cost');
  cases.push({ provider, slug, caip2, address, attempts, pool, body: JSON.stringify(body), status, url, rows });
}
fixture(new URL('fixtures/risks.json', import.meta.url), JSON.stringify({ now, settings, scopes, cases }));
