// Run with Node from this checkout. Exercise the actual job and adapters with no network or database.

import { registerHooks } from 'node:module';
import { fixture } from './fixture.mjs';

const db = `export async function readTokenByAddress(_,chain) { return {token_id:'1', vm:chain.startsWith('solana:')?'svm':'evm'} }
export async function writeTokenEnrichment(target, input) { target.push(...input.declared); target.created=input.createdOnChainAt }`;
registerHooks({
  resolve(name, context, next) {
    if (name === '@invictus/db') return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(db)}` };
    return next(name, context);
  },
});
const { createEnrich } = await import('../../src/jobs/enrich/job.ts');
const vectors = [];
for (const [gecko, trust] of [
  [200, 200],
  [200, 404],
  [404, 200],
  [404, 404],
  [429, 200],
  [200, 502],
  [503, 404],
]) {
  const rows = [];
  const handler = createEnrich({
    db: rows,
    onReport() {},
    fetchDeps: {
      now: () => 1700000000,
      async fetch(url) {
        const listed = url.includes('trustwallet');
        const body = listed ? { description: 'Listed' } : { data: { attributes: { description: 'Shown' } } };
        return { status: listed ? trust : gecko, body: new TextEncoder().encode(JSON.stringify(body)) };
      },
    },
  }).handler;
  let retry = false;
  try {
    await handler({
      event: {
        type: 'token.discovered',
        v: 1,
        chain: 'eip155:8453',
        token: `0x${'11'.repeat(20)}`,
        block: { number: 1 },
      },
    });
  } catch (error) {
    if (!/^(geckoterminal|trust-wallet): (rate limited|status 502)$/.test(error.message)) throw error;
    retry = true;
  }
  vectors.push({
    gecko,
    trust,
    retry,
    rows: rows.map(({ source, extra, fetchedAt }) => ({ source, extra, at: fetchedAt.getTime() / 1000 })),
  });
}
fixture(new URL('fixtures/enrich.json', import.meta.url), JSON.stringify(vectors));

const { base58 } = await import('@invictus/protocols');
const token = base58(Buffer.alloc(32, 11));
const launch = [{ id: token, launchpad: 'pump.fun', createdAt: '2025-01-03T00:00:00Z' }];
const rows = [];
const solana = createEnrich({
  db: rows,
  onReport() {},
  fetchDeps: {
    now: () => 1793900000,
    async fetch(url) {
      const body = url.includes('trustwallet')
        ? { description: 'Listed' }
        : url.includes('jup.ag')
          ? launch
          : { data: { attributes: { description: 'Shown' } } };
      return { status: 200, body: new TextEncoder().encode(JSON.stringify(body)) };
    },
  },
}).handler;
await solana({
  event: {
    type: 'token.discovered',
    v: 1,
    chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
    token,
    block: { number: 10 },
  },
});
fixture(
  new URL('fixtures/launch.json', import.meta.url),
  JSON.stringify({ launch, created: rows.created, rows: rows.map(({ source, extra }) => ({ source, extra })) }),
);
