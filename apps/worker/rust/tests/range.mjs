import assert from 'node:assert/strict';
import { evaluateRangeAlerts } from '../../src/jobs/alert-range.ts';
export async function compare({ db, pool, worker, sql, after, now, user }) {
  const subject = `position:base:uniswap:v3:base:0x${'1'.padStart(40, '0')}:1`;
  await pool.query(
    `INSERT INTO alert.rules(principal_id,kind,subject,condition,delivery,schema_version)
   VALUES ($1,'out-of-range',$2,'{}','{"channels":["inbox","telegram"],"digest":"off","cooldownSeconds":30}',1)`,
    [user, subject],
  );
  const hold = async (inside) => pool.query('UPDATE portfolio.valuations SET in_range=$1', [inside]);
  const ts = async (seconds) => evaluateRangeAlerts(db.as('worker'), new Date(now + seconds * 1000), 10, 300);
  const run = async (seconds) =>
    (await worker.query(sql('range') + sql('notify'), [after, 10, now + seconds * 1000, 300])).rows[0];
  const notes = async () =>
    (
      await pool.query(`SELECT n.kind,n.title,n.subject,n.created_at,d.message,d.status
 FROM alert.notifications n LEFT JOIN alert.deliveries d ON d.notification_id=n.id ORDER BY n.created_at`)
    ).rows;
  await ts(0);
  await hold(false);
  await ts(1);
  const expected = await notes();
  assert.equal(expected.length, 1);
  await pool.query(
    'DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state; UPDATE alert.rules SET last_fired_at=NULL',
  );
  await hold(true);
  await run(0);
  await hold(false);
  await run(1);
  await run(2);
  const titled = structuredClone(expected);
  titled[0].title = 'AAA/BBB on Base left its range';
  titled[0].message.text = titled[0].title;
  assert.deepEqual(await notes(), titled);
  await hold(true);
  await run(3);
  await hold(false);
  await run(4);
  assert.equal((await notes()).length, 1);
  await pool.query("UPDATE asset.tokens SET symbol='<b>BAD</b>' WHERE token_id=1");
  await hold(true);
  await run(40);
  await hold(false);
  await run(41);
  assert.equal((await notes())[1].title, expected[0].title);
  await pool.query(
    `UPDATE alert.rules SET delivery=jsonb_set(delivery,'{digest}','"daily"') WHERE kind='out-of-range'`,
  );
}
