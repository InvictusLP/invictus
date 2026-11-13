import { chainIdOf } from '@invictus/core';
import { base58 } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createEnrich } from '../../src/jobs/enrich/job.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const EVM = chainIdOf('base');
const SVM = chainIdOf('solana');
const evmKey = `0x${'11'.repeat(20)}`;
const mint = base58(Buffer.alloc(32, 7));
const block = { number: 10, hash: '0xabc' };
const event = (chain: string, token: string) => ({
  event: { type: 'token.discovered' as const, v: 1 as const, chain, token, block },
});
const run = { signal: new AbortController().signal, attempt: 1 };

const info = JSON.stringify({
  data: {
    attributes: {
      description: 'A token',
      websites: ['https://example.com', 'javascript:alert(1)', 'http://plain.example'],
      twitter_handle: 'tok',
      telegram_handle: null,
    },
  },
});
const jup = JSON.stringify([
  { id: mint, launchpad: 'pump.fun', createdAt: '2025-01-02T03:04:05Z' },
  { id: 'lookalike' },
]);

describe('enrich job', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
    await sql`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
        VALUES (1, ${EVM}, 'arb', 'evm', 'Arb', 1, 1, 1000), (2, ${SVM}, 'sol', 'svm', 'Sol', 1, 1, 1000)`.execute(
      stack.owner,
    );
    await sql`
      INSERT INTO asset.tokens (chain_no, vm, standard, address) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex')),
        (2, 'svm', 'spl', decode(repeat('07', 32), 'hex'))`.execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  const job = (answer: (url: string) => { status: number; body?: string }) =>
    createEnrich({
      db: stack.as('worker'),
      onReport: vi.fn(),
      fetchDeps: {
        now: () => 1_793_900_000,
        fetch: async (url) => {
          const reply = answer(url);
          return { status: reply.status, retryAfterS: undefined, body: new TextEncoder().encode(reply.body ?? '') };
        },
      },
    }).handler;
  const rows = () =>
    sql<{ token_id: string; source: string; extra: unknown }>`
      SELECT token_id::text, source, extra FROM asset.metadata ORDER BY token_id, source`.execute(stack.owner);

  it('stores only https links, and a second run writes the same rows', async () => {
    const handler = job(() => ({ status: 200, body: info }));
    await handler(event(EVM, evmKey), run);
    const first = (await rows()).rows;
    await handler(event(EVM, evmKey), run);
    expect((await rows()).rows).toEqual(first);
    expect(first).toEqual([
      {
        token_id: '1',
        source: 'geckoterminal',
        extra: {
          description: 'A token',
          links: [{ label: 'example.com', url: 'https://example.com/' }],
          socials: [{ label: 'X', url: 'https://x.com/tok' }],
        },
      },
    ]);
  });

  it("stores Trust Wallet's file as its own row beside GeckoTerminal's", async () => {
    const file = JSON.stringify({ description: 'Listed', website: 'https://listed.example', status: 'active' });
    const handler = job((url) =>
      url.includes('raw.githubusercontent.com') ? { status: 200, body: file } : { status: 200, body: info },
    );
    await handler(event(EVM, evmKey), run);
    const stored = (await rows()).rows.filter((r) => r.token_id === '1');
    expect(stored.map((r) => r.source)).toEqual(['geckoterminal', 'trust-wallet']);
    expect(stored[1]?.extra).toMatchObject({ description: 'Listed' });
  });

  it('keeps a Solana token its own launchpad and creation time, never overwriting the age', async () => {
    const handler = job((url) => (url.includes('jup.ag') ? { status: 200, body: jup } : { status: 404 }));
    await handler(event(SVM, mint), run);
    await handler(event(SVM, mint), run);
    const stored = (await rows()).rows.filter((r) => r.token_id === '2');
    expect(stored).toEqual([{ token_id: '2', source: 'jupiter', extra: { launchpad: 'pump.fun' } }]);
    const age = await sql<{ at: Date }>`
      SELECT created_on_chain_at AS at FROM asset.tokens WHERE token_id = 2`.execute(stack.owner);
    expect(age.rows[0]?.at.toISOString()).toBe('2025-01-02T03:04:05.000Z');
  });

  it('throws on a rate limit so the queue retries, and on a token not stored yet', async () => {
    await expect(job(() => ({ status: 429 }))(event(EVM, evmKey), run)).rejects.toThrow(/rate limited/);
    await expect(job(() => ({ status: 200, body: info }))(event(EVM, `0x${'22'.repeat(20)}`), run)).rejects.toThrow(
      /not stored/,
    );
  });

  it('refuses an oversized or malformed answer and writes nothing', async () => {
    const before = (await rows()).rows;
    await job(() => ({ status: 200, body: 'x'.repeat(5_000_000) }))(event(EVM, evmKey), run);
    await job(() => ({ status: 200, body: '{"data":{"attributes":{"websites":"no"}}}' }))(event(EVM, evmKey), run);
    expect((await rows()).rows).toEqual(before);
  });

  it('skips a pool event', async () => {
    const handler = job(() => {
      throw new Error('no call expected');
    });
    await handler({ event: { type: 'pool.discovered' } } as never, run);
  });
});
