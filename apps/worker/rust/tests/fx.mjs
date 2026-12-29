import { refreshFx } from '../../src/jobs/fx.ts';
import { fixture } from './fixture.mjs';

const currencies = ['EUR', 'IDR', 'JPY'];
const fixtures = [];
for (const bodies of [
  [
    '{"result":"success","base_code":"USD","time_last_update_unix":1793836951,"rates":{"EUR":0.889912123456789123,"IDR":18132.167129,"JPY":1e2}}',
  ],
  ['{"result":"error"}', '{"base":"USD","date":"2024-02-29","rates":{"EUR":"123.456","IDR":0}}'],
  [
    null,
    '{"base":"USD","date":"2025-02-29","rates":{"EUR":1}}',
    null,
    '{"date":"2026-01-01","usd":{"jpy":120,"eur":"1.02"}}',
  ],
  [null, null, null, null],
  [null, '{"base":"USD","date":"2026-+1-01","rates":{"EUR":42}}', '{"date":"2026-01-02","usd":{"eur":"0.92"}}'],
  [
    '{"result":"success","base_code":"USD","time_last_update_unix":123,"rates":{"JPY":"0","EUR":"9.0000000000000000001"}}',
  ],
]) {
  let index = 0;
  const rows = [];
  const urls = [];
  const report = await refreshFx({
    settings: { tick_ms: 3600000, currencies },
    fetchDeps: {
      now: () => 1793900000,
      fetch: async (url) => {
        urls.push(url);
        const body = bodies[index++];
        return { status: body ? 200 : 503, body: new TextEncoder().encode(body ?? '') };
      },
    },
    write: async (rates) => rows.push(...rates.map(({ currency, rate }) => [currency, rate])),
  }).catch((error) => {
    if (!error.message.startsWith('no fiat rates:')) throw error;
    return null;
  });
  fixtures.push({ bodies, urls, source: report?.source ?? null, rates: Object.fromEntries(rows) });
}
fixture(new URL('fixtures/fx.json', import.meta.url), `${JSON.stringify(fixtures, null, 2)}\n`);
