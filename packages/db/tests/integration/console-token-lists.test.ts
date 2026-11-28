import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { addTokenEntry, listTokenEntries, removeTokenEntry, TokenListError } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
let tokenId = 0;
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  await sql
    .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name)
  VALUES (1, 'evm', 'erc20', decode('${'cd'.repeat(20)}', 'hex'), 6, 'USDC', 'USD Coin');`)
    .execute(db);
  tokenId = Number((await sql<{ token_id: string }>`SELECT token_id FROM asset.tokens`.execute(db)).rows[0]?.token_id);
});
afterAll(() => own.drop());

const actorOf = async (role: string) => ({
  actorId:
    (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('T', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});

describe('the verified list', () => {
  it('adds as an admin only, lists the token, and audits the reason', async () => {
    const entry = { list: 'verified', tokenId, reason: 'canonical USDC' } as const;
    await expect(addTokenEntry(db, await actorOf('operator'), entry)).rejects.toThrow(/role admin is required/);
    expect(await listTokenEntries(db, 'verified', 10)).toEqual([]);
    await addTokenEntry(db, await actorOf('admin'), entry);
    expect(await listTokenEntries(db, 'verified', 10)).toEqual([
      expect.objectContaining({ tokenId, symbol: 'USDC', address: 'cd'.repeat(20) }),
    ]);
    const { rows } = await sql<{ details: Record<string, string> }>`
      SELECT details FROM audit.log WHERE action = 'token_list_add' ORDER BY id`.execute(db);
    expect(rows.at(-1)?.details).toMatchObject({ reason: 'canonical USDC' });
  });

  it('removes as an operator, then not_listed; adding again puts it back', async () => {
    const entry = { list: 'verified', tokenId, reason: 'depegged' } as const;
    await removeTokenEntry(db, await actorOf('operator'), entry);
    expect(await listTokenEntries(db, 'verified', 10)).toEqual([]);
    await expect(removeTokenEntry(db, await actorOf('operator'), entry)).rejects.toMatchObject({ code: 'not_listed' });
    await addTokenEntry(db, await actorOf('admin'), { ...entry, reason: 'repegged' });
    expect(await listTokenEntries(db, 'verified', 10)).toHaveLength(1);
  });

  it('refuses a token that does not exist', async () => {
    await expect(
      addTokenEntry(db, await actorOf('admin'), { list: 'verified', tokenId: 999_999, reason: 'none' }),
    ).rejects.toBeInstanceOf(TokenListError);
  });
});
