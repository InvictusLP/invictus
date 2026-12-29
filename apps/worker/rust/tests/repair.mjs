import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { revisionOf } from '@invictus/data';
import { createTestDatabase } from '@invictus/db/tests';
import { sqrtPriceToPrice } from '@invictus/protocols';
import { repairCandles } from '../../src/jobs/candle-repair/index.ts';
import { planHistory } from '../../src/jobs/pool-history/plan.ts';
import { storeHistory } from '../../src/jobs/pool-history/write.ts';
import { settingDefaults } from '../../src/settings.ts';
import { seed } from './market.mjs';

export async function compare(urlOfCluster) {
  const db = await createTestDatabase(urlOfCluster);
  try {
    const pool = db.pool();
    const from = 1793836800;
    const to = from + 86400;
    const now = to + 86400 + 100;
    await seed(pool);
    const q = 1n << 96n;
    const swaps = [];
    const input = [];
    for (const [block, offset, price] of [
      [2, 20, q + 3n],
      [1, 10, q],
      [3, 90, 1n],
      [4, 3700, 2n * q],
    ]) {
      swaps.push({
        revision: revisionOf(block, block),
        time: from + offset,
        price: sqrtPriceToPrice(price, 18, 6),
        amount0: 5n,
        amount1: 7n,
        usd: null,
      });
      input.push({
        block_number: block,
        event_index: block,
        at_s: from + offset,
        amount0: '5',
        amount1: '7',
        sqrt_price: price.toString(),
      });
      await pool.query(
        `INSERT INTO market.swaps(chain_no,block_time,block_hash,tx_hash,event_ordinal,block_number,tx_index,
       event_index,pool_id,amount0,amount1,sqrt_price,tick,decoder_rev,liquidity)
       VALUES (1,to_timestamp($1),decode(repeat('aa',32),'hex'),decode(lpad(to_hex($2::integer),64,'0'),'hex'),
       0,$2,0,$2,1,5,-7,$3,0,1,1)`,
        [from + offset, block, price.toString()],
      );
    }
    const identity = {
      chain: 'eip155:8453',
      protocol: 'uniswap',
      variant: 'v3',
      deployment: 'base',
      poolKey: { kind: 'address', value: `0x${'1'.padStart(40, '0')}` },
    };
    await repairCandles({
      db: db.as('worker'),
      pool: identity,
      from,
      to,
      now,
      settings: settingDefaults['worker.candle_repair'],
    });
    const rows = async () =>
      (
        await pool.query(`SELECT resolution,bucket,basis,coverage,trim_scale(open) AS open,
      trim_scale(high) AS high,trim_scale(low) AS low,trim_scale(close) AS close,volume0,volume1,volume_usd,
      usd_coverage,trades FROM (SELECT * FROM market.candles_ltf UNION ALL SELECT * FROM market.candles_htf) c
      ORDER BY resolution,bucket`)
      ).rows;
    const expected = await rows();
    assert.ok(expected.length > 0);
    const statement = (name) => readFileSync(new URL(`../src/intake/history/${name}.sql`, import.meta.url), 'utf8');
    const fold = statement('repair');
    for (let i = 0; i < 2; i++) {
      await pool.query(
        'DELETE FROM market.candles_ltf WHERE pool_id=1; DELETE FROM market.candles_htf WHERE pool_id=1',
      );
      await pool.query(fold, [1, from, to, from, 18, 6, null]);
      assert.deepEqual(await rows(), expected);
    }
    console.log(`Candle repair matched ${expected.length} TypeScript rows twice`);
    const seedCoverage = () =>
      pool.query(
        `INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
      VALUES(1,'1d',to_timestamp($1),to_timestamp($2),'provider','provider')`,
        [from - 86400, to + 172800],
      );
    const coverage = async () =>
      (
        await pool.query(
          'SELECT resolution,starts_at,ends_at,basis,source FROM market.candle_coverage ORDER BY resolution,starts_at',
        )
      ).rows;
    await seedCoverage();
    await storeHistory({ db: db.as('worker'), poolId: '1', from, to, swaps });
    await storeHistory({ db: db.as('worker'), poolId: '1', from: to, to: to + 86400, swaps: [] });
    const target = await coverage();
    assert.equal(target.length, 8);
    assert.deepEqual(await rows(), expected);
    await pool.query(
      'DELETE FROM market.candle_coverage; DELETE FROM market.candles_ltf; DELETE FROM market.candles_htf',
    );
    await seedCoverage();
    const worker = db.pool({ options: '-c role=worker' });
    for (const start of [from, to]) {
      const args = [1, start, start + 86400];
      await worker.query(statement('cut'), args);
      await worker.query(fold, [...args, start, 18, 6, JSON.stringify(start === from ? input : [])]);
      await worker.query(statement('cover'), args);
    }
    assert.deepEqual(await coverage(), target);
    assert.deepEqual(await rows(), expected);
    // The first indexer range anchors replay. Older disjoint days and later indexer
    // ranges cannot affect its plan, even for a pool with a long history.
    await pool.query(
      `INSERT INTO market.candle_coverage(pool_id,resolution,starts_at,ends_at,basis,source)
        SELECT 1,'1m',to_timestamp($1::bigint + d*86400),to_timestamp($1::bigint + (d+1)*86400),'swap',
          CASE WHEN d < 0 THEN 'history' ELSE 'indexer' END
        FROM generate_series(-60,60,2) d WHERE d NOT BETWEEN 0 AND 3`,
      [from],
    );
    const all = (await coverage()).filter((row) => row.resolution === '1m');
    const expectedPlan = planHistory({
      ownStart: all.find((row) => row.source === 'indexer').starts_at.getTime() / 1000,
      createdAt: undefined,
      now,
      replayDays: 7,
      providerDays: 0,
      held: {
        history: all
          .filter((row) => row.source === 'history')
          .map((row) => ({
            from: row.starts_at.getTime() / 1000,
            to: row.ends_at.getTime() / 1000,
          })),
        provider: [],
      },
    });
    const window = (await worker.query({ text: statement('coverage'), values: [1], rowMode: 'array' })).rows;
    assert.ok(window.length <= 8, `read ${window.length} ranges for seven days`);
    assert.equal(window.at(-1)[0], 'indexer');
    assert.deepEqual(
      planHistory({
        ownStart: Number(window.at(-1)[1]),
        createdAt: undefined,
        now,
        replayDays: 7,
        providerDays: 0,
        held: { history: window.slice(0, -1).map(([, a, b]) => ({ from: Number(a), to: Number(b) })), provider: [] },
      }),
      expectedPlan,
    );
    console.log('Pool history matched TypeScript candles, empty day, provider cuts and six joined coverage rows');
  } finally {
    await db.drop();
  }
}
