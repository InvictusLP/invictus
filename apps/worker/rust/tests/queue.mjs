// Use the same gate as cargo test. Build first so a container never waits for compilation.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createTestDatabase } from '@invictus/db/tests';
import { seed } from './market.mjs';

export async function compare(urlOfCluster, binary) {
  const db = await createTestDatabase(urlOfCluster);
  try {
    const url = new URL(db.url);
    const name = url.pathname.slice(1);
    if (!/^t_[0-9a-f]{32}$/.test(name) || !['127.0.0.1', 'localhost'].includes(url.hostname))
      throw new Error('expected isolated local database');
    const pool = db.pool();
    await seed(pool);
    await pool.query(
      'INSERT INTO market.pool_state(pool_id,block_number,block_time,tick,revision) VALUES (1,2,now(),0,9007199254740993)',
    );
    await pool.query(
      "INSERT INTO asset.tokens (chain_no,vm,standard,address) VALUES (1,'evm','erc20',decode(repeat('33',20),'hex'))",
    );
    await pool.query(`
      INSERT INTO dex.protocols (slug,name) VALUES ('aerodrome','Aerodrome');
      INSERT INTO dex.variants(protocol_id,slug,vm,family,pool_model,position_model,fee_kind,fees_accrue)
        VALUES (2,'v2','evm','reserve','contract','lp_token','fixed','in_reserves');
      INSERT INTO dex.deployments(chain_no,vm,variant_id,slug,official_source) VALUES (1,'evm',2,'main','test');
      INSERT INTO dex.contracts(deployment_id,role,vm,address) VALUES(2,'factory','evm',decode(repeat('aa',20),'hex'));
      INSERT INTO market.pools(chain_no,variant_id,family,pool_model,deployment_id,pool_ref,pair_id,token0_id,
        token1_id,fee_kind,curve) VALUES(1,2,'reserve','contract',2,decode(repeat('bb',20),'hex'),1,1,2,'dynamic','stable');`);
    const nonce = randomBytes(16).toString('hex');
    await db.pool().query(`
      CREATE ROLE queue_fixture_worker LOGIN IN ROLE worker PASSWORD '${nonce}';
      ALTER ROLE queue_fixture_worker SET invictus.test_instance = '${name}';
      REVOKE UPDATE ON system.outbox FROM worker;
      UPDATE worker_job.control SET owner='rust';
      INSERT INTO system.settings(key,value) VALUES ('worker.lease','{"ttl_ms":15000,"renew_ms":25,"drain_ms":10000}')
        ON CONFLICT(key) DO UPDATE SET value=excluded.value;
      CREATE FUNCTION worker_job.slow_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(0.6);
        NEW.finished_at := clock_timestamp();
        RETURN NEW;
      END $$;
      CREATE TRIGGER slow_history BEFORE UPDATE ON worker_job.jobs FOR EACH ROW
        WHEN (NEW.kind='pool-history' AND NEW.key LIKE '%:test:%' AND NEW.state='done')
        EXECUTE FUNCTION worker_job.slow_history();
      CREATE TABLE worker_job.effects (key text PRIMARY KEY);
      GRANT SELECT, INSERT ON worker_job.effects TO queue_fixture_worker;`);
    const result = spawnSync(binary, ['--ignored', '--nocapture'], {
      env: { ...process.env, RPC_BASE_PRIMARY: 'https://rpc.invalid' },
      input: JSON.stringify([name, Number(url.port), nonce]),
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 30000,
    });
    if (result.status !== 0) throw new Error('queue test failed');
  } finally {
    await db.drop();
  }
}
