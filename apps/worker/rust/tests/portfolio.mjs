// The valuation and alert comparisons share a disposable database in dependency order.
import { readFileSync } from 'node:fs';
import { createTestDatabase } from '@invictus/db/tests';
import { seed } from './market.mjs';

export async function compare(urlOfCluster) {
  const db = await createTestDatabase(urlOfCluster);
  try {
    const pool = db.pool();
    await seed(pool);
    const user = '01900000-0000-7000-8000-00000000000a';
    await pool.query(`
      INSERT INTO market.pool_state (pool_id,block_number,block_time,sqrt_price,tick,liquidity)
        VALUES (1,6,now(),power(2::numeric,96),0,1);
      INSERT INTO market.positions (position_id,chain_no,variant_id,position_model,pool_id,position_ref,owner,
          status,range_lower,range_upper,liquidity,block_number) OVERRIDING SYSTEM VALUE
        VALUES (1,1,1,'nft',1,decode('01','hex'),decode(repeat('04',20),'hex'),'open',-60,60,1000000000000000000,1);`);
    await pool.query('INSERT INTO users.principals(id) VALUES ($1)', [user]);
    await pool.query(
      `INSERT INTO wallet.wallets(id,principal_id,vm,address,kind,origin)
      VALUES ($1,$1,'evm',decode(repeat('04',20),'hex'),'imported','imported')`,
      [user],
    );
    await pool.query(
      `INSERT INTO portfolio.holdings(principal_id,wallet_id,position_id,status,opened_at) VALUES ($1,$1,1,'open',to_timestamp(8))`,
      [user],
    );
    const worker = db.pool({ options: '-c role=worker' });
    const sql = (name) => {
      const folder =
        name === 'purge' ? 'queue' : ['range', 'notify', 'account', 'digest'].includes(name) ? 'alerts' : 'portfolio';
      return readFileSync(new URL(`../src/intake/${folder}/${name}.sql`, import.meta.url), 'utf8');
    };
    const after = '00000000-0000-0000-0000-000000000000';
    const now = Date.UTC(2027, 0, 10, 12);
    for (const name of ['valuation', 'range', 'account', 'digest', 'purge']) {
      const file = new URL(`./${name}.mjs`, import.meta.url);
      const { compare } = await import(file);
      await compare({ db, pool, worker, sql, user, after, now });
      console.log(`${name} comparison passed`);
    }
  } finally {
    await db.drop();
  }
}
