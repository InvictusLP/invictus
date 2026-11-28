import { operationPageSchema, operationSchema } from '@invictus/contracts';
import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { buildServer } from '../../src/server.ts';
import type { Services } from '../../src/services.ts';
import { defaultSettings } from '../../src/settings.ts';
import { serverBase, silentLog, webOrigin } from '../fakes/services.ts';
import { type Opened, openSession } from '../fakes/session.ts';

let database: TestDatabase;
let owner: pg.Pool;
let reader: pg.Pool;
let redis: Redis;
let app: FastifyInstance;

const get = (url: string, session: Opened) =>
  app.inject({ method: 'GET', url, headers: { cookie: `__Host-invictus_session=${session.cookie}` } });
const del = (url: string, session: Opened) =>
  app.inject({
    method: 'DELETE',
    url,
    headers: { cookie: `__Host-invictus_session=${session.cookie}`, origin: webOrigin },
  });
const hex = (n: number) => `\\x${n.toString(16).padStart(40, '0')}`;
const POOL = 'base:uniswap:v3:base:0x0000000000000000000000000000000000000001';
let sequence = 0;

/** An operation with its subjects and steps, created `minutes` ago; each step is [kind, status, tx byte, block]. */
async function operation(
  session: Opened,
  walletId: string,
  options: {
    kind?: string;
    status: string;
    minutes: number;
    subjects?: [string, string][];
    steps?: [string, string, number | null, number | null][];
    error?: object;
  },
) {
  const { rows } = await owner.query<{ id: string; public_id: string }>(
    `INSERT INTO execution.operations (principal_id, wallet_id, kind, chain_no, status, summary, request, error, created_at)
     VALUES ($1, $2, $3, 1, $4, $5, '{}', $6, now() - make_interval(mins => $7)) RETURNING id, public_id`,
    [
      session.principal,
      walletId,
      options.kind ?? 'swap',
      options.status,
      `Operation ${++sequence}`,
      options.error ?? null,
      options.minutes,
    ],
  );
  const { id, public_id } = rows[0] as { id: string; public_id: string };
  for (const [kind, ref] of options.subjects ?? [])
    await owner.query(
      'INSERT INTO execution.operation_subjects (operation_id, principal_id, kind, ref) VALUES ($1, $2, $3, $4)',
      [id, session.principal, kind, ref],
    );
  for (const [index, [kind, status, txByte, block]] of (options.steps ?? []).entries()) {
    const step = await owner.query<{ id: string }>(
      `INSERT INTO execution.steps (principal_id, operation_id, seq, idx, chain_no, kind, status, call)
       VALUES ($1, $2, $3, $3, 1, $4, $5, '{}') RETURNING id`,
      [session.principal, id, index, kind, status],
    );
    if (txByte !== null)
      await owner.query(
        `INSERT INTO execution.attempts (principal_id, step_id, chain_no, format, cause, nonce, sign_by, signed_bytes,
           tx_hash, private, included_block, first_sent_at)
         VALUES ($1, $2, 1, 'evm-tx', 'first', $3, now(), '\\x01', decode(repeat($4, 32), 'hex'), false, $5, now())`,
        [session.principal, step.rows[0]?.id, index, txByte.toString(16).padStart(2, '0'), block],
      );
  }
  return public_id;
}

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool({ max: 2 });
  reader = database.pool({ max: 4, options: '-c role=api' });
  redis = new Redis(inject('redisUrl'));
  app = await buildServer({
    ...serverBase,
    settings: () => ({
      ...defaultSettings,
      'api.gate': { ...defaultSettings['api.gate'], public: { perMinute: 100_000, burst: 10_000 } },
    }),
    kind: 'public',
    services: { pool: reader, redis, ping: async () => true } as unknown as Services,
    log: silentLog,
    lifecycle: { draining: false },
  });
  await owner.query(`INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
    VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true)`);
});

afterAll(async () => {
  await app.close();
  redis.disconnect();
  await Promise.all([owner.end(), reader.end()]);
  await database.drop();
});

const wallet = async (session: Opened, n: number) =>
  (
    await owner.query<{ id: string }>(
      `INSERT INTO wallet.wallets (principal_id, vm, address, kind, origin) VALUES ($1, 'evm', $2, 'embedded', 'created') RETURNING id`,
      [session.principal, hex(n)],
    )
  ).rows[0]?.id ?? '';

describe('getOperation', () => {
  it('answers an operation with its subjects, steps, the latest hash and the block it was included in', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-get');
    const id = await operation(a, await wallet(a, 1), {
      status: 'pending',
      minutes: 5,
      subjects: [['pool', POOL]],
      steps: [
        ['approve', 'done', 0xaa, 100],
        ['swap', 'pending', 0xbb, null],
        ['fee', 'waiting', null, null],
      ],
    });
    const res = await get(`/v1/operations/${id}`, a);
    expect(res.statusCode).toBe(200);
    const body = operationSchema.parse(res.json());
    expect(body).toMatchObject({
      id,
      kind: 'swap',
      chain: 'base',
      status: 'pending',
      review: null,
      awaiting: { index: 2 },
      txHash: `0x${'bb'.repeat(32)}`,
      includedAt: null,
      confirmations: null,
      detail: null,
      subjects: [{ type: 'pool', id: POOL }],
      wallet: 'evm:0x0000000000000000000000000000000000000001',
      steps: [
        { index: 0, step: 'approve', status: 'done', txHash: `0x${'aa'.repeat(32)}` },
        { index: 1, step: 'swap', status: 'pending', txHash: `0x${'bb'.repeat(32)}` },
        { index: 2, step: 'fee', status: 'waiting', txHash: null },
      ],
    });
    expect(body.submittedAt).not.toBeNull();
  });

  it('says nothing awaits once the operation is final, and carries its error', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-final');
    const id = await operation(a, await wallet(a, 2), {
      status: 'failed',
      minutes: 1,
      steps: [['swap', 'failed', 0xcc, 7]],
      error: { code: 'reverted', message: 'The swap reverted' },
    });
    const body = operationSchema.parse((await get(`/v1/operations/${id}`, a)).json());
    expect(body).toMatchObject({
      awaiting: null,
      includedAt: '7',
      error: { code: 'reverted', message: 'The swap reverted' },
    });
  });

  it('answers 404 for another account’s operation and 401 without a session', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-a');
    const b = await openSession(reader, redis, 'did:privy:op-b');
    const id = await operation(a, await wallet(a, 3), { status: 'review', minutes: 1 });
    expect((await get(`/v1/operations/${id}`, b)).statusCode).toBe(404);
    expect((await get(`/v1/operations/${id}`, a)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/v1/operations/${id}` })).statusCode).toBe(401);
  });
});

describe('listOperations', () => {
  it('lists newest first, by kind, by open or final, and by a subject a pool also matches through its positions', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-list');
    const w = await wallet(a, 4);
    const oldest = await operation(a, w, {
      status: 'finalized',
      minutes: 30,
      kind: 'swap',
      subjects: [['pool', POOL]],
    });
    const middle = await operation(a, w, {
      status: 'pending',
      minutes: 20,
      kind: 'add',
      subjects: [['position', `${POOL}:7`]],
    });
    const newest = await operation(a, w, {
      status: 'review',
      minutes: 10,
      kind: 'swap',
      subjects: [['wallet', 'evm:0x1']],
    });
    const ids = async (query = '') =>
      operationPageSchema.parse((await get(`/v1/operations${query}`, a)).json()).items.map((item) => item.id);
    expect(await ids()).toEqual([newest, middle, oldest]);
    expect(await ids('?kind=add')).toEqual([middle]);
    expect(await ids('?status=open')).toEqual([newest, middle]);
    expect(await ids('?status=final')).toEqual([oldest]);
    expect(await ids(`?subject=pool:${encodeURIComponent(POOL)}`)).toEqual([middle, oldest]);
    expect(await ids(`?subject=position:${encodeURIComponent(`${POOL}:7`)}`)).toEqual([middle]);
    expect(await ids('?subject=wallet:evm:0x1')).toEqual([newest]);
  });

  it('pages with a cursor, and a cursor that is not one is 400', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-page');
    const w = await wallet(a, 5);
    const made = [
      await operation(a, w, { status: 'pending', minutes: 3 }),
      await operation(a, w, { status: 'pending', minutes: 2 }),
      await operation(a, w, { status: 'pending', minutes: 1 }),
    ];
    const first = operationPageSchema.parse((await get('/v1/operations?limit=2', a)).json());
    expect(first.items.map((item) => item.id)).toEqual([made[2], made[1]]);
    expect(first.nextCursor).toBe('2');
    const second = operationPageSchema.parse((await get('/v1/operations?limit=2&cursor=2', a)).json());
    expect(second.items.map((item) => item.id)).toEqual([made[0]]);
    expect(second.nextCursor).toBeNull();
    expect((await get('/v1/operations?cursor=abc', a)).statusCode).toBe(400);
  });

  it('shows one account nothing of another’s operations', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-iso-a');
    const b = await openSession(reader, redis, 'did:privy:op-iso-b');
    await operation(a, await wallet(a, 6), { status: 'pending', minutes: 1 });
    expect(operationPageSchema.parse((await get('/v1/operations', b)).json()).items).toEqual([]);
  });
});

describe('abandonOperation', () => {
  const status = async (id: string) =>
    (
      await owner.query<{ status: string; finished: boolean }>(
        'SELECT status, finished_at IS NOT NULL AS finished FROM execution.operations WHERE public_id = $1',
        [id],
      )
    ).rows[0];

  it('ends a review and releases what it held, and closing it again changes nothing', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-abandon');
    const w = await wallet(a, 7);
    const id = await operation(a, w, { status: 'review', minutes: 1 });
    await owner.query(
      `INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals) VALUES (1, 'evm', 'erc20', decode(repeat('ab', 20), 'hex'), 6)
       ON CONFLICT DO NOTHING`,
    );
    await owner.query(
      `INSERT INTO execution.reservations (principal_id, operation_id, wallet_id, token_id, amount)
       SELECT $1, o.id, $2, (SELECT min(token_id) FROM asset.tokens), 5 FROM execution.operations o WHERE o.public_id = $3`,
      [a.principal, w, id],
    );
    expect((await del(`/v1/operations/${id}`, a)).statusCode).toBe(204);
    expect(await status(id)).toEqual({ status: 'abandoned', finished: true });
    const held = await owner.query('SELECT 1 FROM execution.reservations WHERE released_at IS NULL');
    expect(held.rowCount).toBe(0);
    expect((await del(`/v1/operations/${id}`, a)).statusCode).toBe(204);
    expect(operationSchema.parse((await get(`/v1/operations/${id}`, a)).json()).status).toBe('abandoned');
  });

  it('leaves an expired review as it is and answers the same', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-expired');
    const id = await operation(a, await wallet(a, 8), { status: 'expired', minutes: 1 });
    expect((await del(`/v1/operations/${id}`, a)).statusCode).toBe(204);
    expect((await status(id))?.status).toBe('expired');
  });

  it.each(['submitted', 'pending', 'confirmed', 'finalized', 'failed'])(
    'is 409 operation_signed once it is %s',
    async (state) => {
      const a = await openSession(reader, redis, `did:privy:op-signed-${state}`);
      const id = await operation(a, await wallet(a, 100 + ++sequence), { status: state, minutes: 1 });
      const res = await del(`/v1/operations/${id}`, a);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ code: 'operation_signed' });
      expect((await status(id))?.status).toBe(state);
    },
  );

  it('answers 404 for another account’s operation and leaves it', async () => {
    const a = await openSession(reader, redis, 'did:privy:op-ab-a');
    const b = await openSession(reader, redis, 'did:privy:op-ab-b');
    const id = await operation(a, await wallet(a, 9), { status: 'review', minutes: 1 });
    expect((await del(`/v1/operations/${id}`, b)).statusCode).toBe(404);
    expect((await status(id))?.status).toBe('review');
  });
});
