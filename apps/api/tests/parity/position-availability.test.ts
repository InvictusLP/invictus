import { createTestDatabase, type TestDatabase } from '@invictus/db/tests';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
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
  if (status === 503) {
    expect(agreed(rs)).toEqual(agreed(ts));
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

it.each([
  "status = 'closed', closed_at = now()",
  'pool_id = (SELECT pool_id FROM market.positions WHERE position_id = 7)',
  'range_upper = -400000',
])('refuses a contradictory open holding: %s', async (change) => {
  await owner.query(`UPDATE market.positions SET ${change} WHERE position_id = 2`);
  await read(first, 503);
  await read(summary, 503);
});

it('refuses competing pool bindings even without a second holding, then a holding missing from the wallet', async () => {
  await owner.query(`INSERT INTO market.positions
    (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
    SELECT chain_no,variant_id,position_model,1,position_ref,decode(repeat('bb',20),'hex'),'open',-60,60,1,2
    FROM market.positions WHERE position_id = 2`);
  await read(first, 503);
  await read(summary, 503);
  await restore();
  await read(first, 200);
  await owner.query("UPDATE portfolio.holdings SET status = 'closed', closed_at = now() WHERE position_id = 2");
  await read(first, 503);
  await read(summary, 503);
});

it('leaves out a withdrawn position whose token was kept, and refuses once its row holds liquidity again', async () => {
  const add = (liquidity: number) =>
    owner.query(
      `INSERT INTO market.positions
      (chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
      SELECT chain_no,variant_id,position_model,pool_id,decode('7e01','hex'),owner,'open',-60,60,$1,2
      FROM market.positions WHERE position_id = 2
      ON CONFLICT (pool_id,position_ref) DO UPDATE SET liquidity = excluded.liquidity`,
      [liquidity],
    );
  const [page, totals] = [await read(first, 200), await read(summary, 200)];
  await add(0);
  expect(await read(first, 200)).toEqual(page);
  expect(await read(summary, 200)).toEqual(totals);
  await add(1);
  await read(first, 503);
  await read(summary, 503);
});
