import { poolPageSchema } from '@invictus/contracts';
import { type ConformanceFixtures, conformanceCases } from '@invictus/contracts/tests';
import { describe, expect, it } from 'vitest';

// The contract suite the mock passes (`mocks/contract.test.ts`), run against a real API: set `INVICTUS_API_ORIGIN` to
// a local `apps/api` (for example `http://127.0.0.1:3001`) and run `pnpm --filter @invictus/web test`. Without it the
// suite is skipped. A route the API does not serve yet is listed in `UNSERVED` and is skipped only while it answers 501,
// so the list shrinks as routes arrive and any other 501 fails. Only reads that need no sign-in run here.
const origin = process.env.INVICTUS_API_ORIGIN?.replace(/\/$/, '');

/** The sign-in-free reads `apps/api` still answers with 501 (`NOT_IMPLEMENTED` in its routes); each one is removed here when the API serves it. */
const UNSERVED = new Set(['searchPools', 'getToken', 'getPool', 'getPoolDepth', 'estimatePoolRange']);

/** Reads whose fixed query amounts fit one pool's decimals and not another's, so a 400 for the pool listed first is no defect. */
const NEEDS_A_POOL_SIZED_AMOUNT = new Set(['quoteZap', 'quoteSwap']);

/** One pool and its token from the API's own list; the account's ids are never used by a read without sign-in. */
async function fixtures(): Promise<ConformanceFixtures> {
  const page = poolPageSchema.parse(await (await fetch(`${origin}/v1/pools`)).json());
  const first = page.items[0];
  if (!first) throw new Error('the API lists no pool to read with');
  const { chain, protocol, variant, deployment, poolKey } = first.identity;
  return {
    pool: { chain, protocol, variant, deployment, poolKey: poolKey.value },
    tokenAddress: first.base.address ?? 'native',
    positionId: 'unused',
    walletId: 'unused',
  };
}

describe.skipIf(!origin)('the real API against the contract', async () => {
  const cases = origin
    ? conformanceCases(await fixtures()).filter(
        (entry) => entry.caller === 'anon' && !NEEDS_A_POOL_SIZED_AMOUNT.has(entry.operationId),
      )
    : [];

  it.for(cases)('$operationId answers its contract shape', async (entry, { skip }) => {
    // A redirect is never followed: the route asked for must answer itself.
    const response = await fetch(origin + entry.url, { headers: { accept: 'application/json' }, redirect: 'error' });
    if (UNSERVED.has(entry.operationId) && response.status === 501) skip('not served by the API yet');
    expect(response.status).toBe(entry.status);
    expect(entry.schema.safeParse(await response.json()).error?.issues ?? []).toEqual([]);
  });
});

it('keeps the browser on our own API: the client sends every request to the configured origin or this one', async () => {
  const { readFileSync } = await import('node:fs');
  const client = readFileSync(new URL('../src/api/client.ts', import.meta.url), 'utf8');
  // The one place a request leaves the page: our API origin, never a literal address.
  expect(client.match(/https?:\/\//g) ?? []).toEqual([]);
});
