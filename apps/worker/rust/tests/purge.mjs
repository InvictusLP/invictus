import assert from 'node:assert/strict';
import { purgeIdempotencyKeys } from '../../src/jobs/idempotency-purge.ts';

export async function compare({ db, pool, worker, sql, user, now }) {
  const seed = () =>
    pool.query(
      `
   INSERT INTO system.idempotency_keys(principal_id,key,route,request_hash,resource,response_status,expires_at)
   SELECT $1,'fixture-'||i,'test',decode(repeat('11',32),'hex'),'test',200,
     $2::timestamptz+i*interval '1 ms' FROM generate_series(-4,1) AS i ON CONFLICT DO NOTHING`,
      [user, new Date(now)],
    );
  const remaining = async () => (await pool.query('SELECT key FROM system.idempotency_keys ORDER BY key')).rows;
  await seed();
  const expected = await purgeIdempotencyKeys(db.as('worker'), new Date(now), 2);
  const saved = await remaining();
  assert.equal(expected, 4);
  await seed();
  for (const n of [2, 2, 0]) assert.equal((await worker.query(sql('purge'), [now, 2])).rowCount, n);
  assert.deepEqual(await remaining(), saved);
}
