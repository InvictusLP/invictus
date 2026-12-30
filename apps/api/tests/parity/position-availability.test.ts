import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { EMPTY, FULL, seed, tokenHash } from './seed.ts';
import { agreed, askRust, askTypeScript, cookie, signIn, startRust, startTypeScript } from './servers.ts';

let database: TestDatabase;
let owner: pg.Pool;
let redis: Redis;
let app: Awaited<ReturnType<typeof startTypeScript>>;
let rust: Awaited<ReturnType<typeof startRust>>;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseUrl'));
  owner = database.pool();
  await seed(owner);
  redis = new Redis(inject('redisUrl'), { db: 4 });
  await signIn(owner, redis, { [tokenHash('full')]: FULL, [tokenHash('empty')]: EMPTY }, EMPTY);
  app = await startTypeScript(database.pool({ options: '-c role=api' }), redis);
  rust = await startRust(database.url);
});

afterAll(async () => {
  await rust?.stop();
  await app?.close();
  redis?.disconnect();
  await database?.drop();
});

async function read(path: string, status: number, account = 'full') {
  const ask = { headers: cookie(account) };
  const [ts, rs] = await Promise.all([askTypeScript(app, path, ask), askRust(rust.port, path, ask)]);
  for (const answer of [ts, rs]) expect(answer.status, path).toBe(status);
  expect(agreed(rs), path).toEqual(agreed(ts));
  if (status === 503) {
    expect(rs.headers['cache-control']).toBe('no-store');
    expect(rs.body).toEqual({
      type: 'about:blank',
      title: 'Data unavailable',
      status,
      code: 'unavailable',
      instance: expect.stringMatching(/^urn:trace:/),
    });
  }
  return rs.body;
}

const first = '/v1/me/positions?limit=1';
const summary = '/v1/me/portfolio/summary';

async function restore() {
  await owner.query(`UPDATE portfolio.holdings SET status = 'open', closed_at = NULL WHERE position_id = 2;
    UPDATE market.positions SET status = 'closed', closed_at = now() WHERE position_id > 60;
    UPDATE market.positions p SET owner = w.address, status = 'open', closed_at = NULL, pool_id = 3, range_upper = -379880
    FROM portfolio.holdings h JOIN wallet.wallets w ON w.id = h.wallet_id
    WHERE p.position_id = h.position_id AND p.position_id = 2`);
}
beforeEach(restore);

it('checks beyond the page and only within the requested account and chain', async () => {
  const page = await read(first, 200);
  await owner.query("UPDATE market.positions SET owner = decode(repeat('a1',20),'hex') WHERE position_id = 2");
  await read(first, 503);
  await read(summary, 503);
  await read(`${summary}?chain=base`, 503);
  await read(`${summary}?chain=solana`, 200);
  await read(first, 200, 'empty');
  await read('/v1/me/wallets', 200);
  await read('/v1/me/portfolio/history?cursor=0', 200);
  await restore();
  expect(await read(first, 200)).toEqual(page);
});

it.each(["status = 'closed', closed_at = now()", 'range_upper = -400000'])(
  'refuses a contradictory open holding: %s',
  async (change) => {
    await owner.query(`UPDATE market.positions SET ${change} WHERE position_id = 2`);
    await read(first, 503);
    await read(summary, 503);
  },
);

it('refuses competing pool bindings even without a second holding', async () => {
  await owner.query(`INSERT INTO market.positions
    (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
    SELECT chain_no,variant_id,position_model,1,position_ref,decode(repeat('bb',20),'hex'),'open',-60,60,1,2
    FROM market.positions WHERE position_id = 2`);
  await read(first, 503);
  await read(summary, 503);
});

type List = { positions: { id: string }[]; nextCursor: string | null; pending: number };
type Summary = { pending: number; activeRanges: number; health: Record<string, { positions: number }> };
const all = '/v1/me/positions?limit=100';
const list = async () => (await read(all, 200)) as List;
const unread = { status: 'unavailable', reason: 'a position is still being read' };
const unknown = { valueUsd: unread, percent: null };
const withheld = {
  activeLiquidityUsd: unread,
  totalPnlUsd: unread,
  totalReturnPercent: unread,
  unclaimedFeesUsd: unread,
  unclaimed: { largest: null },
  health: { inRange: unknown, nearEdge: unknown, outOfRange: unknown },
};
const VALUATION = `DELETE FROM portfolio.valuations va USING portfolio.holdings h
  WHERE h.id = va.holding_id AND h.position_id`;

async function expectPending(pending: number, whole: List) {
  const [page, totals] = [await list(), (await read(summary, 200)) as Summary];
  expect(page.pending).toBe(pending);
  expect(page.positions).toHaveLength(whole.positions.length - pending);
  expect(totals).toMatchObject({ pending, ...withheld });
  const counted = Object.values(totals.health).reduce((n, { positions }) => n + positions, 0);
  expect(counted).toBe(page.positions.length);
  return page;
}

describe('a position still being read', () => {
  let kept: { valuations: unknown; tokens: unknown };
  beforeAll(async () => {
    kept = (
      await owner.query(`SELECT (SELECT json_agg(v) FROM portfolio.valuations v) AS valuations,
        (SELECT json_agg(t) FROM asset.tokens t) AS tokens`)
    ).rows[0];
  });
  afterEach(async () => {
    await owner.query('UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2');
    await owner.query(
      `INSERT INTO portfolio.valuations SELECT * FROM json_populate_recordset(NULL::portfolio.valuations, $1)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(kept.valuations)],
    );
    await owner.query(
      `UPDATE asset.tokens t SET name = k.name FROM json_populate_recordset(NULL::asset.tokens, $1) k
       WHERE k.token_id = t.token_id AND t.name IS DISTINCT FROM k.name`,
      [JSON.stringify(kept.tokens)],
    );
  });

  it.each([
    ['no valuation', `${VALUATION} = 2`],
    ['no history', "UPDATE portfolio.holdings SET status = 'closed', closed_at = now() WHERE position_id = 2"],
    ['no liquidity', 'UPDATE market.positions SET liquidity = NULL WHERE position_id = 2'],
    [
      'an unnamed pool',
      'UPDATE market.positions SET pool_id = (SELECT pool_id FROM market.positions WHERE position_id = 7) WHERE position_id = 2',
    ],
  ])('keeps the valued ones and counts the one with %s, then lists it once it is read', async (_, change) => {
    const [whole, totals] = [await list(), await read(summary, 200)];
    expect(whole.pending).toBe(0);
    await owner.query(change);
    const page = await expectPending(1, whole);
    expect(whole.positions.filter(({ id }) => !page.positions.some((row) => row.id === id))).toHaveLength(1);
    expect(await read(`${summary}?chain=base`, 200)).toMatchObject({ pending: 1 });
    expect(await read(`${summary}?chain=solana`, 200)).toMatchObject({ pending: 0 });
    expect(await read(all, 200, 'empty')).toMatchObject({ positions: [], pending: 0 });
    await restore();
    await owner.query('UPDATE market.positions SET liquidity = 1002 WHERE position_id = 2');
    await owner.query(
      `INSERT INTO portfolio.valuations SELECT * FROM json_populate_recordset(NULL::portfolio.valuations, $1)
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(kept.valuations)],
    );
    expect(await list()).toEqual(whole);
    expect(await read(summary, 200)).toEqual(totals);
  });

  it('counts a position whose token has no name', async () => {
    const whole = await list();
    await owner.query(`UPDATE asset.tokens SET name = '' WHERE token_id =
      (SELECT token0_id FROM market.positions JOIN market.pools USING (pool_id) WHERE position_id = 2)`);
    const { positions, pending } = await list();
    expect(pending).toBeGreaterThan(0);
    expect(positions.length + pending).toBe(whole.positions.length);
    expect(await read(summary, 200)).toMatchObject({ pending, ...withheld });
  });

  it('answers the count alone when no position is valued, never an empty account', async () => {
    const whole = await list();
    const direct = whole.positions.filter(({ id }) => !id.startsWith('solana:')).length;
    await owner.query(`${VALUATION} < 7`);
    expect((await expectPending(direct, whole)).pending).toBeGreaterThan(1);
  });

  it('gives every page the same count, and loses or repeats no valued position', async () => {
    await owner.query(`${VALUATION} = 2`);
    const whole = await list();
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = (await read(`/v1/me/positions?limit=2${cursor ? `&cursor=${cursor}` : ''}`, 200)) as List;
      expect(page.pending).toBe(1);
      seen.push(...page.positions.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(whole.positions.map(({ id }) => id));
  });

  it('refuses when another position, or the same one, is contradictory', async () => {
    await owner.query(`${VALUATION} = 2`);
    await owner.query("UPDATE market.positions SET owner = decode(repeat('a1',20),'hex') WHERE position_id = 2");
    await read(first, 503);
    await read(summary, 503);
    await restore();
    await read(first, 200);
    await owner.query("UPDATE market.positions SET status = 'closed', closed_at = now() WHERE position_id = 1");
    await read(first, 503);
    await read(summary, 503);
    await owner.query("UPDATE market.positions SET status = 'open', closed_at = NULL WHERE position_id = 1");
  });
});

it('leaves a withdrawn position whose token was kept out of the list and the count', async () => {
  const add = (liquidity: number) =>
    owner.query(
      `INSERT INTO market.positions
      (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
      SELECT chain_no,variant_id,position_model,pool_id,decode('7e01','hex'),owner,'open',-60,60,$1,2
      FROM market.positions WHERE position_id = 2
      ON CONFLICT (pool_id,position_ref) DO UPDATE SET liquidity = excluded.liquidity`,
      [liquidity],
    );
  const [page, totals] = [await read(all, 200), await read(summary, 200)];
  expect(page).toMatchObject({ pending: 0 });
  await add(0);
  expect(await read(all, 200)).toEqual(page);
  expect(await read(summary, 200)).toEqual(totals);
  await add(1);
  expect(await read(all, 200)).toEqual({ ...(page as List), pending: 1 });
});
