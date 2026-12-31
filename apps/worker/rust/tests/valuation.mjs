import assert from 'node:assert/strict';
import { tickToSqrtPrice } from '@invictus/protocols';
import { valueOpenHoldings } from '../../src/jobs/position-valuation.ts';
export async function compare({ pool, db, worker, sql, after, now }) {
  const row = async () =>
    (
      await pool.query(`SELECT amount0::text,amount1::text,pool_tick,in_range,trim_scale(value_usd) AS usd,value_state,block_number,as_of
 FROM portfolio.valuations`)
    ).rows;
  for (const tick of [-100, 60, -60, 0, 59, 100, 0]) {
    await pool.query('UPDATE market.pool_state SET tick=$1,sqrt_price=$2 WHERE pool_id=1', [
      tick,
      tickToSqrtPrice(tick).toString(),
    ]);
    await valueOpenHoldings(db.as('worker'), new Date(now), 1);
    const expected = await row();
    assert.equal(expected.length, 1);
    await pool.query('DELETE FROM portfolio.valuations');
    await worker.query(sql('valuation'), [after, 1, now]);
    assert.deepEqual(await row(), expected);
    if (tick === -100)
      await pool.query(`INSERT INTO asset.prices(token_id,price_usd,state,observed_at)
     VALUES (1,2,'exact',now()),(2,1,'stale',now())`);
  }
}
