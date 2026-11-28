import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  addPasskey,
  advanceSignCount,
  changeSetting,
  endSession,
  findPasskey,
  listFlags,
  listPasskeyIds,
  listSettings,
  openConsoleSession,
  readAudit,
  readMaintainer,
  recordAuditExport,
  recordMaintainerAudit,
  requireRole,
  seedFirstMaintainer,
  setFlag,
  settingAt,
  settingHistory,
  stopAllFlags,
  touchSession,
  verifyAuditChain,
} from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

const sha = (text: string) => createHash('sha256').update(text).digest();
const url = inject('databaseUrl');
const NOW = new Date('2026-11-09T12:00:00Z');
const LIMITS = { idleMs: 3_600_000, absoluteMs: 28_800_000 };
const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);

let database: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  database = await createTestDatabase(url);
  db = database.owner;
});
afterAll(() => database.drop());

async function open(token: string, started: Date, active: Date, removed = false) {
  const maintainer = await sql<{ id: string }>`
    INSERT INTO console.maintainers (name, login, role, removed_at)
    VALUES ('A', ${`${randomUUID()}@example.org`}, 'operator', ${removed ? NOW : null}) RETURNING id`.execute(db);
  const id = maintainer.rows[0]?.id;
  await sql`INSERT INTO console.sessions (maintainer_id, token_hash, device_hash, started_at, last_active_at)
    VALUES (${id}, ${sha(token)}, ${sha('device')}, ${started}, ${active})`.execute(db);
  return id;
}
const touch = (token: string, device = 'device') =>
  touchSession(db, { tokenHash: sha(token), deviceHash: sha(device) }, { now: NOW, ...LIMITS });

describe('console sessions', () => {
  it('opens a live session and marks it active', async () => {
    const id = await open('live', at(60_000), at(60_000));
    expect(await touch('live')).toMatchObject({ id, role: 'operator' });
    const { rows } = await sql<{ last_active_at: Date }>`
      SELECT last_active_at FROM console.sessions WHERE token_hash = ${sha('live')}`.execute(db);
    expect(rows[0]?.last_active_at).toEqual(NOW);
  });

  it('refuses another device, an unknown cookie, an idle or over-long session and a removed maintainer', async () => {
    await open('device', at(60_000), at(60_000));
    await open('idle', at(7_200_000), at(3_600_001));
    await open('old', at(28_800_001), at(60_000));
    await open('gone', at(60_000), at(60_000), true);
    expect(await touch('device', 'other')).toBeNull();
    expect(await touch('unknown')).toBeNull();
    expect(await touch('idle')).toBeNull();
    expect(await touch('old')).toBeNull();
    expect(await touch('gone')).toBeNull();
  });

  it('ends a session once', async () => {
    await open('ending', at(60_000), at(60_000));
    const found = await touch('ending');
    expect(await endSession(db, found?.sessionId ?? '', NOW)).toBe(true);
    expect(await endSession(db, found?.sessionId ?? '', NOW)).toBe(false);
    expect(await touch('ending')).toBeNull();
  });

  it('seeds the first maintainer only while none exists', async () => {
    const own = await createTestDatabase(url);
    try {
      expect(await seedFirstMaintainer(own.owner, 'first@example.org')).toBe(true);
      expect(await seedFirstMaintainer(own.owner, 'second@example.org')).toBe(false);
    } finally {
      await own.drop();
    }
  });
});

describe('console passkeys', () => {
  const login = `${randomUUID()}@example.org`;
  const credentialId = Buffer.from(randomUUID());
  it('stores a passkey once, finds it with its maintainer and refuses a replayed counter', async () => {
    const { rows } = await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('P', ${login}, 'admin') RETURNING id`.execute(db);
    const maintainerId = rows[0]?.id ?? '';
    expect(await readMaintainer(db, login)).toEqual({ id: maintainerId, name: 'P', passkeys: 0 });
    const key = { maintainerId, credentialId, publicKey: Buffer.from('key'), signCount: 0n };
    expect(await addPasskey(db, key)).toBe(true);
    expect(await addPasskey(db, key)).toBe(false);
    expect((await readMaintainer(db, login))?.passkeys).toBe(1);
    const found = await findPasskey(db, credentialId);
    expect(found).toMatchObject({ maintainerId, role: 'admin', signCount: 0n });
    const id = found?.passkeyId ?? '';
    expect(await advanceSignCount(db, id, 0n)).toBe(true); // an authenticator that never counts
    expect(await advanceSignCount(db, id, 5n)).toBe(true);
    expect(await advanceSignCount(db, id, 5n)).toBe(false);
    expect(await advanceSignCount(db, id, 3n)).toBe(false);
    expect(await advanceSignCount(db, id, 0n)).toBe(false); // a counter that fell back to 0
  });

  it('opens a session with its sign-in audit record', async () => {
    const maintainerId = (await readMaintainer(db, login))?.id ?? '';
    const sessionId = await openConsoleSession(db, {
      maintainerId,
      tokenHash: sha('fresh'),
      deviceHash: sha('device'),
      now: NOW,
      ip: '203.0.113.9',
      method: 'passkey',
    });
    const { rows } = await sql<{ action: string; subject: string; actor_kind: string }>`
      SELECT action, subject, actor_kind FROM audit.log WHERE actor_id = ${maintainerId}`.execute(db);
    expect(rows).toEqual([{ action: 'sign_in', subject: sessionId, actor_kind: 'maintainer' }]);
    expect(await touch('fresh')).toMatchObject({ id: maintainerId });
  });
});

describe('console roles at the data layer', () => {
  const add = async (role: string, removed = false) =>
    (
      await sql<{ id: string }>`
        INSERT INTO console.maintainers (name, login, role, removed_at)
        VALUES ('R', ${`${randomUUID()}@example.org`}, ${role}, ${removed ? NOW : null}) RETURNING id`.execute(db)
    ).rows[0]?.id ?? '';

  it('lets a role do what it and the roles under it may', async () => {
    const [viewer, operator, admin] = [await add('viewer'), await add('operator'), await add('admin')];
    await expect(requireRole(db, viewer as string, 'viewer')).resolves.toBeUndefined();
    await expect(requireRole(db, operator as string, 'operator')).resolves.toBeUndefined();
    await expect(requireRole(db, admin as string, 'operator')).resolves.toBeUndefined();
    await expect(requireRole(db, admin as string, 'admin')).resolves.toBeUndefined();
  });

  it('refuses a lower role, a removed maintainer and an unknown one', async () => {
    await expect(requireRole(db, await add('viewer'), 'operator')).rejects.toThrow(/role operator is required/);
    await expect(requireRole(db, await add('operator'), 'admin')).rejects.toThrow(/role admin is required/);
    await expect(requireRole(db, await add('admin', true), 'viewer')).rejects.toThrow(/is required/);
    await expect(requireRole(db, randomUUID(), 'viewer')).rejects.toThrow(/is required/);
  });

  it('lists the credential ids of a maintainer', async () => {
    const id = await add('viewer');
    expect(await listPasskeyIds(db, id)).toEqual([]);
    const credentialId = Buffer.from(randomUUID());
    await addPasskey(db, { maintainerId: id, credentialId, publicKey: Buffer.from('k'), signCount: 0n });
    expect(await listPasskeyIds(db, id)).toEqual([credentialId]);
  });
});

describe('console settings', () => {
  const actorOf = async (role = 'admin') => ({
    actorId: (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('S', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id as string,
    ip: '203.0.113.9',
  });

  it('writes a setting never written as revision 1, then moves it on only from its current revision', async () => {
    const actor = await actorOf();
    expect(
      await changeSetting(db, actor, { key: 'console.access', value: { a: 1 }, expected: 0n, reason: 'first' }),
    ).toBe(1n);
    expect(
      await changeSetting(db, actor, { key: 'console.access', value: { a: 2 }, expected: 1n, reason: 'second' }),
    ).toBe(2n);
    await expect(
      changeSetting(db, actor, { key: 'console.access', value: { a: 3 }, expected: 1n, reason: 'late' }),
    ).rejects.toMatchObject({ code: 'stale' });
    await expect(
      changeSetting(db, actor, { key: 'console.access', value: { a: 3 }, expected: 0n, reason: 'again' }),
    ).rejects.toMatchObject({ code: 'stale' });
    await expect(
      changeSetting(db, actor, { key: 'never.written', value: {}, expected: 4n, reason: 'x' }),
    ).rejects.toMatchObject({ code: 'stale' });
    expect((await listSettings(db)).find((row) => row.key === 'console.access')).toMatchObject({
      value: { a: 2 },
      revision: 2n,
    });
  });

  it('keeps every value in the history and restores one as a rollback', async () => {
    const actor = await actorOf();
    await changeSetting(db, actor, { key: 'rolled.back', value: { v: 'one' }, expected: 0n, reason: 'one' });
    await changeSetting(db, actor, { key: 'rolled.back', value: { v: 'two' }, expected: 1n, reason: 'two' });
    expect(await settingAt(db, 'rolled.back', 1n)).toEqual({ value: { v: 'one' } });
    expect(await settingAt(db, 'rolled.back', 9n)).toBeNull();
    await changeSetting(db, actor, {
      key: 'rolled.back',
      value: { v: 'one' },
      expected: 2n,
      reason: 'undo',
      rollbackOf: 1n,
    });
    const history = await settingHistory(db, 'rolled.back', 10);
    expect(history.map((entry) => [entry.revision, entry.reason, entry.rollbackOf])).toEqual([
      [3n, 'undo', 1n],
      [2n, 'two', null],
      [1n, 'one', null],
    ]);
    const { rows } = await sql<{
      action: string;
    }>`SELECT action FROM audit.log WHERE subject = 'rolled.back' ORDER BY id`.execute(db);
    expect(rows.map((row) => row.action)).toEqual(['setting_change', 'setting_change', 'setting_rollback']);
  });

  it('refuses a non-admin, and the history cannot be edited', async () => {
    await expect(
      changeSetting(db, await actorOf('operator'), { key: 'x.y', value: {}, expected: 0n, reason: 'no' }),
    ).rejects.toThrow(/role admin is required/);
    await expect(sql`UPDATE system.settings_history SET reason = 'edited'`.execute(db)).rejects.toThrow();
    await expect(sql`DELETE FROM system.settings_history`.execute(db)).rejects.toThrow();
  });
});

describe('console flags', () => {
  let own: TestDatabase;
  let db: TestDatabase['owner'];
  beforeAll(async () => {
    own = await createTestDatabase(url);
    db = own.owner;
    await sql
      .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'uniswap', 'Uniswap');
INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (deployment_id, chain_no, vm, variant_id, slug, official_source)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 1, 'base', 'docs');`)
      .execute(db);
  });
  afterAll(() => own.drop());
  const actorOf = async (role: string) => ({
    actorId: (
      await sql<{ id: string }>`
      INSERT INTO console.maintainers (name, login, role) VALUES ('F', ${`${randomUUID()}@example.org`}, ${role}) RETURNING id`.execute(
        db,
      )
    ).rows[0]?.id as string,
    ip: '203.0.113.9',
  });
  const state = async (deploymentId: number, action: string) =>
    (await listFlags(db)).find((row) => row.deploymentId === deploymentId && row.action === action);

  it('turns an action on with its cycle, off keeping the cycle, and records before and after', async () => {
    const operator = await actorOf('operator');
    const deploymentId = (await listFlags(db))[0]?.deploymentId as number;
    expect(deploymentId).toBeGreaterThan(0);
    await setFlag(db, operator, { deploymentId, action: 'swap', enabled: true, cycleRef: 'cycle-7' });
    expect(await state(deploymentId, 'swap')).toMatchObject({ enabled: true, cycleRef: 'cycle-7' });
    await setFlag(db, operator, { deploymentId, action: 'swap', enabled: false });
    expect(await state(deploymentId, 'swap')).toMatchObject({ enabled: false, cycleRef: 'cycle-7' });
    const { rows } = await sql<{ details: unknown }>`
      SELECT details FROM audit.log WHERE action = 'flag_set' AND subject = ${`${deploymentId}:swap`} ORDER BY id`.execute(
      db,
    );
    expect(rows.map((row) => row.details)).toEqual([
      { before: 'unset', after: 'on' },
      { before: 'on', after: 'off' },
    ]);
  });

  it('stops every action at once, and refuses a viewer', async () => {
    const operator = await actorOf('operator');
    const deploymentId = (await listFlags(db))[0]?.deploymentId as number;
    await setFlag(db, operator, { deploymentId, action: 'deposit', enabled: true, cycleRef: 'cycle-8' });
    await setFlag(db, operator, { deploymentId, action: 'remove', enabled: true, cycleRef: 'cycle-8' });
    expect(await stopAllFlags(db, operator)).toBeGreaterThanOrEqual(2);
    expect((await state(deploymentId, 'deposit'))?.enabled).toBe(false);
    expect((await state(deploymentId, 'remove'))?.enabled).toBe(false);
    expect(await stopAllFlags(db, operator)).toBe(0);
    const viewer = await actorOf('viewer');
    await expect(setFlag(db, viewer, { deploymentId, action: 'swap', enabled: true, cycleRef: 'x' })).rejects.toThrow(
      /role operator is required/,
    );
    await expect(stopAllFlags(db, viewer)).rejects.toThrow(/role operator is required/);
  });
});

describe('console audit viewer', () => {
  let own: TestDatabase;
  let owner: TestDatabase['owner'];
  let viewerId: string;
  let operatorId: string;
  beforeAll(async () => {
    own = await createTestDatabase(url);
    owner = own.owner;
    const add = async (role: string) =>
      (
        await sql<{
          id: string;
        }>`INSERT INTO console.maintainers (name, login, role) VALUES ('A', ${`${role}@example.org`}, ${role}) RETURNING id`.execute(
          owner,
        )
      ).rows[0]?.id as string;
    viewerId = await add('viewer');
    operatorId = await add('operator');
    for (const [action, subject] of [
      ['flag_set', 'a'],
      ['setting_change', 'b'],
      ['flag_set', 'c'],
    ] as const)
      await recordMaintainerAudit(owner, {
        maintainerId: operatorId,
        action,
        subject,
        details: { n: 1 },
        ip: '203.0.113.9',
      });
  });
  afterAll(() => own.drop());

  const window = { from: new Date(Date.now() - 3_600_000), to: new Date(Date.now() + 3_600_000) };

  it('reads newest first, filtered, and continues after the last row of a page', async () => {
    const all = await readAudit(owner, operatorId, { ...window, limit: 10 });
    expect(all.map((row) => row.subject)).toEqual(['c', 'b', 'a']);
    expect(
      (await readAudit(owner, operatorId, { ...window, action: 'flag_set', limit: 10 })).map((row) => row.subject),
    ).toEqual(['c', 'a']);
    expect((await readAudit(owner, operatorId, { ...window, subject: 'b', limit: 10 })).length).toBe(1);
    expect((await readAudit(owner, operatorId, { ...window, actorId: randomUUID(), limit: 10 })).length).toBe(0);
    const first = await readAudit(owner, operatorId, { ...window, limit: 2 });
    const last = first.at(-1);
    const rest = await readAudit(owner, operatorId, {
      ...window,
      after: { occurredAt: last?.occurredAt as Date, id: last?.id as bigint },
      limit: 2,
    });
    expect([...first, ...rest].map((row) => row.subject)).toEqual(['c', 'b', 'a']);
    expect(await readAudit(owner, operatorId, { from: new Date(0), to: new Date(1), limit: 5 })).toEqual([]);
  });

  it('refuses a viewer', async () => {
    await expect(readAudit(owner, viewerId, { ...window, limit: 1 })).rejects.toThrow(/role operator is required/);
    await expect(verifyAuditChain(owner, viewerId, 10)).rejects.toThrow(/role operator is required/);
  });

  it('verifies the chain, and names the first row that no longer holds', async () => {
    expect(await verifyAuditChain(owner, operatorId, 100)).toEqual({ checked: 3, firstBad: null });
    const pool = own.pool();
    const client = await pool.connect();
    try {
      const target = (await client.query("SELECT id FROM audit.log WHERE subject = 'b'")).rows[0]?.id;
      // The trigger refuses an edit; a superuser bypassing triggers stands in for tampering on disk.
      await client.query('SET session_replication_role = replica');
      await client.query('UPDATE audit.log SET details = \'{"n": 2}\' WHERE id = $1', [target]);
      expect(await verifyAuditChain(owner, operatorId, 100)).toEqual({ checked: 3, firstBad: BigInt(target) });
    } finally {
      client.release();
    }
  });

  it('records an export by its count', async () => {
    await recordAuditExport(owner, { actorId: operatorId, ip: '203.0.113.9' }, 2);
    const rows = await readAudit(owner, operatorId, { ...window, action: 'audit_export', limit: 5 });
    expect(rows[0]?.details).toEqual({ count: 2 });
  });
});
