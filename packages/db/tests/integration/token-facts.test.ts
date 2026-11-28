import { sql } from 'kysely';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { readTokensWithoutDecimals, writeTokenFacts } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let db: TestDatabase;
const hex = (n: number) => Buffer.alloc(20, n);
const ids: string[] = [];

beforeAll(async () => {
  db = await createTestDatabase(inject('databaseUrl'));
  await sql`
    INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
    VALUES (1, 'eip155:1', 'test', 'evm', 'Test', 1, 1, 1000), (2, 'eip155:2', 'other', 'evm', 'Other', 1, 1, 1000)`.execute(
    db.owner,
  );
  for (const [chain, n] of [
    [1, 1],
    [1, 2],
    [1, 3],
    [2, 4],
  ] as const) {
    const { rows } = await sql<{ token_id: string }>`
      INSERT INTO asset.tokens (chain_no, vm, standard, address) VALUES (${chain}, 'evm', 'erc20', ${hex(n)})
      RETURNING token_id::text AS token_id`.execute(db.owner);
    ids.push(rows[0]?.token_id as string);
  }
});
afterAll(async () => {
  await db?.drop();
});

it('pages the tokens of one chain without decimals from a cursor, in token order', async () => {
  const worker = db.as('worker');
  expect((await readTokensWithoutDecimals(worker, 'eip155:1', '0', 2)).map((t) => t.token_id)).toEqual([
    ids[0],
    ids[1],
  ]);
  const next = await readTokensWithoutDecimals(worker, 'eip155:1', ids[1] as string, 2);
  expect(next).toEqual([{ token_id: ids[2], address: hex(3).toString('hex') }]);
});

it('sets decimals once and fills an empty symbol and name only, so a retry changes nothing', async () => {
  const worker = db.as('worker');
  const first = [
    { tokenId: ids[0] as string, decimals: 6, symbol: 'USDC', name: 'USD Coin' },
    { tokenId: ids[1] as string, decimals: 18, symbol: null, name: null },
  ];
  expect(await writeTokenFacts(worker, first)).toBe(2);
  expect(await writeTokenFacts(worker, first)).toBe(0);
  expect(await writeTokenFacts(worker, [{ tokenId: ids[0] as string, decimals: 8, symbol: 'X', name: 'X' }])).toBe(0);
  const { rows } = await sql<{ decimals: number; symbol: string | null }>`
    SELECT decimals, symbol FROM asset.tokens WHERE token_id = ${ids[0]}::bigint`.execute(db.owner);
  expect(rows[0]).toEqual({ decimals: 6, symbol: 'USDC' });
  expect((await readTokensWithoutDecimals(worker, 'eip155:1', '0', 10)).map((t) => t.token_id)).toEqual([ids[2]]);
  expect(await writeTokenFacts(worker, [])).toBe(0);
});

it('refuses decimals the column does not hold', async () => {
  await expect(
    writeTokenFacts(db.as('worker'), [{ tokenId: ids[2] as string, decimals: 40, symbol: null, name: null }]),
  ).rejects.toThrow();
});
