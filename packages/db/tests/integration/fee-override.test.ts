import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createMigrator, readFeeOverride } from '../../src/index.ts';
import type { DB } from '../../src/schema.ts';
import { MIGRATED, poolTracker } from '../index.ts';

// A maintainer's per-account fee (a custom rate or an exemption, with expiry) is read before the schedule.
const url = inject('databaseUrl');
const [ME, OTHER, OPS] = [randomUUID(), randomUUID(), randomUUID()];
const at = (hours: number) => new Date(Date.UTC(2026, 0, 1, hours));

describe('fee overrides', () => {
  const pools = poolTracker();
  const database = `fee_override_${randomUUID().replaceAll('-', '')}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let db: Kysely<DB>;

  const insert = (principal: string, kind: string, from: number, to: number | null, rate: string | null, extra = '') =>
    pool.query(
      `INSERT INTO execution.fee_exemptions (principal_id, fee_kind, starts_at, ends_at, set_by, rate_billionths, reason${extra ? ', removed_at, removed_by' : ''})
       VALUES ($1, $2, $3, $4, $5, $6, 'agreed'${extra})`,
      [principal, kind, at(from), to === null ? null : at(to), OPS, rate],
    );
  const code = async (statement: string, params: unknown[] = []): Promise<string | null> => {
    try {
      await pool.query(statement, params);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE DATABASE ${database} TEMPLATE ${MIGRATED}`);
    await admin.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO migrator`);
    const testUrl = new URL(url);
    testUrl.pathname = `/${database}`;
    pool = pools.open({ connectionString: testUrl.href, max: 2 });
    db = new Kysely<DB>({
      dialect: new PostgresDialect({ pool: pools.open({ connectionString: testUrl.href, max: 1 }) }),
    });
    expect((await createMigrator(db as Kysely<unknown>).migrateToLatest()).error).toBeUndefined();
    await pool.query(
      "INSERT INTO console.maintainers (id, name, login, role) VALUES ($1, 'Ops', 'ops@example', 'operator')",
      [OPS],
    );
    await pool.query('INSERT INTO users.principals (id) VALUES ($1), ($2)', [ME, OTHER]);
  }, 60_000);

  afterAll(async () => {
    await pools.close();
    if (admin) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  it('answers a custom rate, an exemption, and nothing outside the window, of another kind or account', async () => {
    await insert(ME, 'swap', 0, 10, '2500000');
    await insert(ME, 'platform', 0, null, null);
    expect(await readFeeOverride(db, ME, 'swap', at(5))).toEqual({ exempt: false, rateBillionths: 2_500_000n });
    expect(await readFeeOverride(db, ME, 'platform', at(5000))).toEqual({ exempt: true });
    expect(await readFeeOverride(db, ME, 'swap', at(10))).toBeUndefined();
    expect(await readFeeOverride(db, ME, 'swap', at(-1))).toBeUndefined();
    expect(await readFeeOverride(db, ME, 'performance', at(5))).toBeUndefined();
    expect(await readFeeOverride(db, OTHER, 'swap', at(5))).toBeUndefined();
  });

  it('ignores a removed override and takes the latest start among overlapping ones', async () => {
    await insert(OTHER, 'swap', 0, null, '9', ", now(), '" + OPS + "'");
    expect(await readFeeOverride(db, OTHER, 'swap', at(5))).toBeUndefined();
    await insert(OTHER, 'swap', 0, null, '100');
    await insert(OTHER, 'swap', 3, null, '200');
    expect(await readFeeOverride(db, OTHER, 'swap', at(5))).toEqual({ exempt: false, rateBillionths: 200n });
    expect(await readFeeOverride(db, OTHER, 'swap', at(1))).toEqual({ exempt: false, rateBillionths: 100n });
  });

  it('refuses a rate above one, a missing reason and a removal without its maintainer', async () => {
    const base = 'INSERT INTO execution.fee_exemptions (principal_id, fee_kind, starts_at, set_by';
    expect(
      await code(`${base}, rate_billionths, reason) VALUES ($1, 'swap', now(), $2, 1000000001, 'x')`, [ME, OPS]),
    ).toBe('23514');
    expect(await code(`${base}) VALUES ($1, 'swap', now(), $2)`, [ME, OPS])).toBe('23514');
    expect(await code(`${base}, reason, removed_at) VALUES ($1, 'swap', now(), $2, 'x', now())`, [ME, OPS])).toBe(
      '23514',
    );
  });

  it('shows an account only its own overrides under the api role, and the worker all', async () => {
    const as = async (role: string, principal: string) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL ROLE ${role}`);
        await c.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
        return Number((await c.query('SELECT count(*)::int AS n FROM execution.fee_exemptions')).rows[0].n);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    const mine = Number(
      (await pool.query('SELECT count(*)::int AS n FROM execution.fee_exemptions WHERE principal_id = $1', [ME]))
        .rows[0].n,
    );
    expect(await as('api', ME)).toBe(mine);
    expect(await as('api', randomUUID())).toBe(0);
    expect(await as('worker', randomUUID())).toBeGreaterThan(mine);
  });
});
