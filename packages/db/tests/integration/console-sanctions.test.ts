import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { lookupSanction, sanctionsSummary } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const listed = Buffer.alloc(20, 0xab);
let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
});
afterAll(() => own.drop());

describe('sanctions list', () => {
  it('says empty with no refresh time before the worker has loaded it', async () => {
    expect(await sanctionsSummary(db)).toEqual({ count: 0, refreshedAt: null });
    expect(await lookupSanction(db, 'evm', listed)).toBeNull();
  });

  it('finds a listed address by vm and bytes, and not the same bytes on the other vm', async () => {
    await sql`
      INSERT INTO compliance.sanctioned_addresses (vm, address, list_entry, listed_on, refreshed_at)
      VALUES ('evm', ${listed}, 'SDN entry 1', '2024-01-02', '2026-11-12T00:00:00Z')`.execute(db);
    expect(await lookupSanction(db, 'evm', listed)).toMatchObject({ listEntry: 'SDN entry 1' });
    expect(await lookupSanction(db, 'svm', Buffer.alloc(32, 0xab))).toBeNull();
    expect(await sanctionsSummary(db)).toEqual({ count: 1, refreshedAt: new Date('2026-11-12T00:00:00Z') });
  });
});
