import assert from 'node:assert/strict';
import { sendDigests } from '../../src/jobs/alert-digest.ts';
export async function compare({ db, pool, worker, sql, after, now }) {
  const tomorrow = now + 86400000;
  const notes = async () =>
    (
      await pool.query(`SELECT title,payload,message FROM alert.notifications n
 JOIN alert.deliveries d ON n.id=d.notification_id WHERE n.kind='info'`)
    ).rows;
  await sendDigests(db.as('worker'), new Date(tomorrow), 10, 20);
  const expected = await notes();
  assert.equal(expected.length, 1);
  assert.match(expected[0].message.text, /AAA\/BBB on Base left its range/);
  await pool.query(`DELETE FROM alert.deliveries WHERE notification_id IN (SELECT id FROM alert.notifications WHERE kind='info');
 DELETE FROM alert.notifications WHERE kind='info'`);
  for (let i = 0; i < 2; i++) await worker.query(sql('digest'), [after, 10, tomorrow, 20]);
  assert.deepEqual(await notes(), expected);
}
