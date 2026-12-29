// A followed position's events become its holder's ledger, under a login with the worker's grants and nothing more.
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
    const nonce = randomBytes(16).toString('hex');
    const user = '01900000-0000-7000-8000-00000000000a';
    const other = '01900000-0000-7000-8000-00000000000b';
    const pool = db.pool();
    await seed(pool);
    await pool.query(`
      INSERT INTO dex.contracts (deployment_id, vm, role, address)
        VALUES (1, 'evm', 'position_manager', decode(repeat('c3', 20), 'hex'));
      -- Token 1 wraps a canonical coin; token 2 has no feed. No decimals, so the amounts stay readable.
      INSERT INTO asset.groups (slug, name, class) VALUES ('eth', 'Ether', 'native');
      INSERT INTO asset.tokens (chain_no, vm, standard, decimals, group_id, issuance)
        SELECT 1, 'evm', 'native', 0, group_id, 'canonical' FROM asset.groups;
      UPDATE asset.tokens SET decimals = 0;
      UPDATE asset.tokens SET equivalent_id = 3, equivalence = 'wrapper' WHERE token_id = 1;
      INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, range_lower,
          range_upper, liquidity, block_number)
        VALUES (1, 1, 'nft', 1, decode('0123', 'hex'), decode(repeat('04', 20), 'hex'), 'open', -60, 60, 50, 200);
      -- Burned before anyone read it.
      INSERT INTO market.positions (chain_no, variant_id, position_model, pool_id, position_ref, owner, status, range_lower,
          range_upper, liquidity, block_number, closed_at)
        VALUES (1, 1, 'nft', 1, decode('0124', 'hex'), decode(repeat('04', 20), 'hex'), 'closed', -60, 60, 0, 200, now());
      INSERT INTO users.principals (id) VALUES ('${user}');
      -- One principal with two wallets, so a move between them is one holding ended and one begun.
      INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin) VALUES
        ('${user}', '${user}', 'evm', decode(repeat('04', 20), 'hex'), 'imported', 'imported'),
        ('${other}', '${user}', 'evm', decode(repeat('05', 20), 'hex'), 'imported', 'imported');
      CREATE ROLE history_worker LOGIN IN ROLE worker PASSWORD '${nonce}';
      REVOKE UPDATE ON system.outbox FROM worker;
      UPDATE worker_job.control SET owner = 'rust';
      -- What the indexer and the clock do, for the test to call at its moment.
      CREATE FUNCTION public.fixture_step(step text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN
        IF step = 'due' THEN
          UPDATE market.position_histories SET due_at = now();
        ELSIF step = 'only' THEN
          DELETE FROM market.positions WHERE position_ref = decode('0124', 'hex');
        ELSIF step = 'changed' THEN
          UPDATE market.positions SET owner = decode(repeat('05', 20), 'hex'), liquidity = 31, revision = revision + 1;
        ELSIF step = 'emptied' THEN
          UPDATE market.positions SET liquidity = 0, revision = revision + 1;
        ELSIF step = 'burned' THEN
          UPDATE market.positions SET status = 'closed', closed_at = now(), revision = revision + 1;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO history_worker;
      GRANT EXECUTE ON FUNCTION public.fixture_step(text) TO history_worker;`);
    const result = spawnSync(
      binary,
      ['--ignored', '--exact', 'intake::portfolio::manager::tests::followed_positions', '--nocapture'],
      { input: JSON.stringify([name, Number(url.port), nonce]), stdio: ['pipe', 'inherit', 'inherit'], timeout: 30000 },
    );
    if (result.status !== 0) throw new Error('position history test failed');
  } finally {
    await db.drop();
  }
}
