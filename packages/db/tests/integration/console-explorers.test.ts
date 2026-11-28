import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ExplorerError, listExplorers, setExplorer } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  await sql
    .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
`)
    .execute(db);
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

describe('explorers', () => {
  const entry = (over = {}) => ({
    chainNo: 1,
    name: 'Basescan',
    rank: 0,
    txUrl: 'https://basescan.org/tx/{hash}',
    addressUrl: 'https://basescan.org/address/{address}',
    reason: 'first host',
    ...over,
  });

  it('sets as an admin only, lists it unchecked, and audits the change and what it replaced', async () => {
    await expect(setExplorer(db, await actorOf('operator'), entry())).rejects.toThrow(/role admin is required/);
    expect(await listExplorers(db)).toEqual([]);
    await setExplorer(db, await actorOf('admin'), entry());
    expect(await listExplorers(db)).toEqual([expect.objectContaining({ chain: 'base', checkedAt: null })]);
    await setExplorer(db, await actorOf('admin'), entry({ rank: 2, reason: 'demoted' }));
    const { rows } = await sql<{ details: { previousRank?: number; rank: number } }>`
      SELECT details FROM audit.log WHERE action = 'explorer_set' ORDER BY id`.execute(db);
    expect(rows.map((row) => [row.details.previousRank ?? null, row.details.rank])).toEqual([
      [null, 0],
      [0, 2],
    ]);
  });

  it('keeps a check while the patterns stand and clears it when one changes', async () => {
    await sql`UPDATE network.explorers SET checked_at = now()`.execute(db);
    await setExplorer(db, await actorOf('admin'), entry({ rank: 1 }));
    expect((await listExplorers(db))[0]?.checkedAt).not.toBeNull();
    await setExplorer(db, await actorOf('admin'), entry({ txUrl: 'https://base.blockscout.com/tx/{hash}' }));
    expect((await listExplorers(db))[0]?.checkedAt).toBeNull();
  });

  it('refuses an unknown chain', async () => {
    await expect(setExplorer(db, await actorOf('admin'), entry({ chainNo: 99 }))).rejects.toBeInstanceOf(ExplorerError);
  });
});
