import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { HookError, listHooks, reviewHook } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
let hookId = 0;
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  await sql
    .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'uniswap', 'Uniswap');
INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (deployment_id, chain_no, vm, variant_id, slug, official_source)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 1, 'base', 'docs');
INSERT INTO dex.hooks (deployment_id, address, permissions, returns_delta)
  VALUES (1, decode('${'ab'.repeat(20)}', 'hex'), 3, false);`)
    .execute(db);
  hookId = (await listHooks(db, null, 10))[0]?.id ?? 0;
});
afterAll(() => own.drop());

const actorOf = async (role: string) => ({
  actorId:
    (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('H', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id ?? '',
  ip: '203.0.113.9',
});

describe('hook review', () => {
  it('starts unchecked, and an operator may block but not allow', async () => {
    expect(await listHooks(db, 'unchecked', 10)).toEqual([
      expect.objectContaining({ id: hookId, review: 'unchecked', address: 'ab'.repeat(20), deployment: 'base' }),
    ]);
    const operator = await actorOf('operator');
    await expect(reviewHook(db, operator, { hookId, review: 'allowed', reason: 'looks fine' })).rejects.toThrow(
      /role admin is required/,
    );
    expect((await listHooks(db, null, 10))[0]?.review).toBe('unchecked');
    await reviewHook(db, operator, { hookId, review: 'blocked', reason: 'returns a delta we cannot value' });
    expect(await listHooks(db, 'unchecked', 10)).toEqual([]);
  });

  it('lets an admin allow it, keeps the reason, and audits the state it replaced', async () => {
    const admin = await actorOf('admin');
    await reviewHook(db, admin, { hookId, review: 'allowed', reason: 'audited, no custody of funds' });
    expect((await listHooks(db, 'allowed', 10))[0]).toMatchObject({ note: 'audited, no custody of funds' });
    const { rows } = await sql<{ details: Record<string, string> }>`
      SELECT details FROM audit.log WHERE action = 'hook_review' AND subject = ${String(hookId)} ORDER BY id`.execute(
      db,
    );
    expect(rows.at(-1)?.details).toMatchObject({ before: 'blocked', after: 'allowed' });
  });

  it('answers not_found for a hook that is not there', async () => {
    await expect(
      reviewHook(db, await actorOf('admin'), { hookId: 999_999, review: 'blocked', reason: 'none' }),
    ).rejects.toBeInstanceOf(HookError);
  });
});
