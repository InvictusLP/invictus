import assert from 'node:assert/strict';
import { evaluateRangeAlerts } from '../../src/jobs/alert-range.ts';
export async function compare({ db, pool, worker, sql, after, now, user }) {
  const subject = `position:base:uniswap:v3:base:0x${'1'.padStart(40, '0')}:1`;
  await pool.query(
    `INSERT INTO alert.rules(principal_id,kind,subject,condition,delivery,schema_version)
   VALUES ($1,'out-of-range',$2,'{}','{"channels":["inbox","telegram"],"digest":"off","cooldownSeconds":30}',1)`,
    [user, subject],
  );
  await pool.query(`INSERT INTO market.pool_cards
      (pool_id,chain_no,protocol_id,variant_id,base_token_id,quote_token_id,fee_ppb,spacing,has_hook,liquidity,as_of)
    VALUES (1,1,1,1,1,2,500000,60,false,'active',now()) ON CONFLICT DO NOTHING`);
  const hold = async (inside) =>
    pool.query('UPDATE portfolio.valuations SET in_range=$1, pool_tick=$2', [inside, inside ? 0 : 60]);
  const ts = async (seconds) => evaluateRangeAlerts(db.as('worker'), new Date(now + seconds * 1000), 10, 300);
  const run = async (seconds) =>
    (await worker.query(sql('range') + sql('notify'), [after, 10, now + seconds * 1000, 300])).rows[0];
  const notes = async () =>
    (
      await pool.query(`SELECT n.kind,n.title,n.subject,n.created_at,d.message,d.status
 FROM alert.notifications n LEFT JOIN alert.deliveries d ON d.notification_id=n.id ORDER BY n.created_at`)
    ).rows;
  await pool.query(`INSERT INTO dex.deployments (chain_no,vm,variant_id,slug,official_source)
    VALUES (1,'evm',1,'elsewhere','test');
    INSERT INTO market.pools (chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,token0_id,
        token1_id,fee_kind,fee_ppb,tick_spacing)
      SELECT chain_no,variant_id,family,pool_model,2,decode(repeat('eb',20),'hex'),pair_id,token0_id,
        token1_id,fee_kind,fee_ppb,tick_spacing FROM market.pools WHERE pool_id=1`);
  for (const check of [ts, run]) {
    await hold(true);
    await check(0);
    await hold(false);
    await pool.query('UPDATE market.positions SET liquidity=0 WHERE position_id=1');
    await check(1);
    assert.deepEqual(await notes(), []);
    await pool.query(`UPDATE market.positions SET liquidity=1000000000000000000 WHERE position_id=1;
      INSERT INTO market.positions
        (position_id,chain_no,variant_id,position_model,pool_id,position_ref,owner,status,closed_at,range_lower,range_upper,liquidity,block_number)
        OVERRIDING SYSTEM VALUE SELECT 3,chain_no,variant_id,position_model,1,decode('0001','hex'),owner,
          'closed',now(),range_lower,range_upper,liquidity,block_number FROM market.positions WHERE position_id=1`);
    await pool.query(`INSERT INTO portfolio.holdings(principal_id,wallet_id,position_id,status,opened_at)
      SELECT principal_id,wallet_id,3,'open',now() FROM portfolio.holdings WHERE position_id=1`);
    await check(2);
    assert.deepEqual(await notes(), []);
    await pool.query(`DELETE FROM portfolio.holdings WHERE position_id=3;
      UPDATE market.positions SET pool_id=2,status='open',closed_at=NULL WHERE position_id=3`);
    await check(3);
    assert.deepEqual(await notes(), []);
    await pool.query("UPDATE market.positions SET owner=decode(repeat('ff',20),'hex') WHERE position_id=3");
    await check(4);
    assert.equal((await notes()).length, 1);
    await pool.query(`DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state;
      UPDATE alert.rules SET last_fired_at=NULL; DELETE FROM market.positions WHERE position_id=3`);
  }
  await hold(true);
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
  await pool.query('UPDATE portfolio.valuations SET in_range=false');
  await run(0);
  assert.deepEqual(await notes(), []);
  await hold(false);
  await pool.query(`UPDATE market.positions SET status='closed',closed_at=now()`);
  await run(0);
  assert.deepEqual(await notes(), []);
  await pool.query(`UPDATE market.positions SET status='open',closed_at=NULL`);
  await pool.query(`INSERT INTO market.positions
      (position_id,chain_no,variant_id,position_model,pool_id,position_ref,owner,status,range_lower,range_upper,liquidity,block_number)
      OVERRIDING SYSTEM VALUE SELECT 2,chain_no,variant_id,position_model,pool_id,decode('0001','hex'),owner,
        status,range_lower,range_upper,liquidity,block_number FROM market.positions WHERE position_id=1`);
  await run(0);
  assert.deepEqual(await notes(), []);
  await pool.query("UPDATE market.positions SET status='closed',closed_at=now() WHERE position_id=2");
  const { rows: valued } = await pool.query('SELECT to_jsonb(v) AS row FROM portfolio.valuations v');
  for (const [missing, stored, params] of [
    ['UPDATE market.positions SET liquidity=NULL', 'UPDATE market.positions SET liquidity=1000000000000000000'],
    ["UPDATE asset.tokens SET symbol='' WHERE token_id=1", "UPDATE asset.tokens SET symbol='AAA' WHERE token_id=1"],
    ['UPDATE market.pool_cards SET variant_id=9', 'UPDATE market.pool_cards SET variant_id=1'],
    ['UPDATE wallet.wallets SET removed_at=now()', 'UPDATE wallet.wallets SET removed_at=NULL'],
    [
      'DELETE FROM portfolio.valuations',
      'INSERT INTO portfolio.valuations SELECT * FROM jsonb_populate_record(NULL::portfolio.valuations,$1)',
      [valued[0].row],
    ],
  ]) {
    await pool.query(missing);
    await run(0);
    assert.deepEqual(await notes(), []);
    await pool.query(stored, params);
  }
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
