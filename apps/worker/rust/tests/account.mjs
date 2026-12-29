import assert from 'node:assert/strict';
import { evaluateAccountAlerts } from '../../src/jobs/alert-account.ts';
export async function compare({ db, pool, worker, sql, user, after, now }) {
  await pool.query(
    `INSERT INTO alert.rules(principal_id,kind,condition,delivery,schema_version)
 VALUES ($1,'new-login','{}','{"channels":["inbox","telegram"],"digest":"off"}',1)`,
    [user],
  );
  for (const delta of [30, 20, 10])
    await pool.query(
      `INSERT INTO users.sessions(principal_id,token_hash,created_at)
 VALUES($1,decode(repeat($2,32),'hex'),$3)`,
      [user, String(delta), new Date(now - delta * 1000)],
    );
  const notes = async () =>
    (
      await pool.query(`SELECT title,payload,message FROM alert.notifications n
 JOIN alert.deliveries d ON n.id=d.notification_id WHERE n.kind='new-login' ORDER BY payload->>'session'`)
    ).rows;
  await evaluateAccountAlerts(db.as('worker'), new Date(now), 10, 600);
  const expected = await notes();
  assert.equal(expected.length, 2);
  await pool.query(`DELETE FROM alert.deliveries WHERE notification_id IN (SELECT id FROM alert.notifications WHERE kind='new-login');
 DELETE FROM alert.notifications WHERE kind='new-login'`);
  for (const kind of ['new-login', 'new-login', 'key-export'])
    await worker.query(sql('account') + sql('notify'), [after, 10, now, 600, kind]);
  assert.deepEqual(await notes(), expected);
}
