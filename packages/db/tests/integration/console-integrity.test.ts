import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { checkMismatches, latestChecks } from '../../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../index.ts';

let own: TestDatabase;
let db: TestDatabase['owner'];
beforeAll(async () => {
  own = await createTestDatabase(inject('databaseUrl'));
  db = own.owner;
  await sql
    .raw(`
INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms)
  VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000);
INSERT INTO dex.protocols (protocol_id, slug, name) OVERRIDING SYSTEM VALUE VALUES (1, 'uniswap', 'Uniswap');
INSERT INTO dex.variants (variant_id, protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
INSERT INTO dex.deployments (deployment_id, chain_no, vm, variant_id, slug, official_source)
  OVERRIDING SYSTEM VALUE VALUES (1, 1, 'evm', 1, 'base', 'docs');`)
    .execute(db);
});
afterAll(() => own.drop());

describe('integrity reads', () => {
  it('serves the latest check per deployment and name, mismatches first, as the console role', async () => {
    await sql
      .raw(`
INSERT INTO system.checks (deployment_id, name, at_block, checked, mismatches)
  SELECT deployment_id, 'pool_state', 10, 5, 0 FROM dex.deployments;
INSERT INTO system.checks (deployment_id, name, at_block, checked, mismatches)
  SELECT deployment_id, 'pool_state', 20, 5, 1 FROM dex.deployments;
INSERT INTO system.checks (deployment_id, name, at_block, checked, mismatches)
  SELECT deployment_id, 'position.liquidity', 20, 3, 0 FROM dex.deployments;
INSERT INTO system.check_mismatches (check_id, subject, field, stored, onchain)
  SELECT id, 'pool-1', 'liquidity', '1', NULL FROM system.checks WHERE mismatches = 1;`)
      .execute(db);
    const rows = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return latestChecks(trx);
    });
    expect(rows.map((row) => [row.name, row.atBlock, row.mismatches])).toEqual([
      ['pool_state', 20n, 1],
      ['position.liquidity', 20n, 0],
    ]);
    const found = await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL ROLE console`.execute(trx);
      return checkMismatches(trx, rows[0]?.id ?? 0, 10);
    });
    expect(found).toEqual([{ subject: 'pool-1', field: 'liquidity', stored: '1', onchain: null }]);
  });
});
