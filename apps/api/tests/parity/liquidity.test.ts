import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createTestDatabase } from '@invictus/db/tests';
import { expect, inject, it } from 'vitest';
import { seed } from './seed.ts';
import { askRust, startRust } from './servers.ts';

async function accepted(port: number, pool: string, versioned = false) {
  const paths = [`${pool}/depth`, `${pool}/swap-quote?amount=1000000`];
  const good = await Promise.all(paths.map((path) => askRust(port, path)));
  expect(good.map((r) => r.status)).toEqual([200, 200]);
  if (versioned) {
    for (const response of good) expect(response.headers['cache-control']).toBe('public, max-age=0, must-revalidate');
  }
  return async (title: string) => {
    for (const [i, path] of paths.entries()) {
      const tag = good[i]?.headers.etag;
      expect(tag).toBeTypeOf('string');
      for (const headers of [{ 'if-none-match': String(tag) }, { 'if-none-match': '*' }, undefined]) {
        const response = await askRust(port, path, headers ? { headers } : {});
        expect(response, path).toMatchObject({
          status: 503,
          headers: { 'cache-control': 'no-store' },
          body: { code: 'unavailable', title },
        });
        expect(response.headers).not.toHaveProperty('etag');
      }
    }
  };
}

it('refuses an empty book with active liquidity, including when the caller holds an earlier answer', async () => {
  const db = await createTestDatabase(inject('databaseUrl'));
  const owner = db.pool();
  const server = await startRust(db.url);
  try {
    await seed(owner);
    const pool = `/v1/pools/base/uniswap/v3/base/0x${'2'.padStart(40, '0')}`;
    const refused = await accepted(server.port, pool);
    await owner.query('UPDATE market.pools SET created_block = NULL WHERE pool_id = 2');
    await refused('incomplete-history');
    await owner.query("UPDATE market.pool_depth SET points = '[]' WHERE pool_id = 2");
    await refused('incomplete-history');
    await owner.query('UPDATE market.pools SET created_block = 1 WHERE pool_id = 2');
    await refused('liquidity-mismatch');
    await owner.query('UPDATE market.pool_state SET liquidity = NULL WHERE pool_id = 2');
    await refused('The pool state is not stored yet');
    await owner.query('UPDATE market.pool_state SET liquidity = 0 WHERE pool_id = 2');
    const depth = await askRust(server.port, `${pool}/depth`);
    expect(depth.status).toBe(200);
    const { bins } = depth.body as { bins: { base: string; quote: string }[] };
    expect(bins.length).toBeGreaterThan(0);
    expect(bins.every(({ base, quote }) => base === '0' && quote === '0')).toBe(true);
    expect((await askRust(server.port, `${pool}/swap-quote?amount=1000000`)).status).toBe(503);
  } finally {
    await server.stop();
    await db.drop();
  }
});

it('rechecks the real writer’s book on a swap alone and when a fork restores that swap', async () => {
  const db = await createTestDatabase(inject('databaseUrl'));
  const owner = db.pool();
  const server = await startRust(db.url);
  const crate = ['--locked', '-p', 'invictus-indexer', '--features', 'live-store'];
  const replay = (phase: string) =>
    execFileSync('cargo', ['test', ...crate, '--test', 'active_liquidity', '--', '--ignored', '--exact', 'replay'], {
      env: { ...process.env, INDEXER_TEST_CONTAINER: db.url, DEPTH_PHASE: phase },
      stdio: 'inherit',
    });
  try {
    replay('create');
    const pool = '/v1/pools/robinhood/uniswap/v3/uniswap-v3/0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca';
    const { rows } = await owner.query('SELECT pool_id, points FROM market.pool_depth');
    expect(rows[0].points).toEqual([
      { tick: -1, net: '7' },
      { tick: 0, net: '473951844405238306' },
      { tick: 1, net: '-473951844405238313' },
    ]);
    await owner.query(`UPDATE asset.tokens SET symbol='WETH', name='Wrapped Ether', decimals=18,
      fee_category='high', fee_category_at=now() WHERE token_id=(SELECT token0_id FROM market.pools)`);
    const cards = readFileSync(new URL('../../../worker/rust/src/intake/market/cards.sql', import.meta.url), 'utf8');
    await db.pool({ options: '-c role=worker' }).query(cards, [[rows[0].pool_id]]);
    const first = await accepted(server.port, pool, true);
    replay('mismatch');
    await first('liquidity-mismatch');
    replay('match');
    const latest = await accepted(server.port, pool, true);
    replay('rewind');
    await latest('liquidity-mismatch');
    replay('restore');
    await accepted(server.port, pool, true);
  } finally {
    await server.stop();
    await db.drop();
  }
}, 180_000);
