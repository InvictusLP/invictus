import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inQuietHours } from '../../src/jobs/alert-notify.ts';
import { evaluateRangeAlerts, parsePoolSubject, parsePositionSubject } from '../../src/jobs/alert-range.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const P = '01900000-0000-7000-8000-00000000000a';
const H = '01900000-0000-7000-8000-00000000000b';
const SUBJECT = `position:base:uniswap:v3:base:0x${'00'.repeat(19)}01:1`;
const T0 = new Date('2027-01-10T00:00:00Z');
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe('range alerts', () => {
  let stack: Stack;
  let n = 0;
  const run = (now: Date) => evaluateRangeAlerts(stack.as('worker'), now, 1, 300);
  const setRange = (inRange: boolean) =>
    sql`UPDATE portfolio.valuations SET in_range = ${inRange}, pool_tick = ${inRange ? 0 : 60} WHERE holding_id = ${H}`.execute(
      stack.owner,
    );
  const rule = async (
    kind: string,
    delivery: object = { channels: ['inbox'], cooldownSeconds: 0, quietHours: null, digest: 'off' },
  ) => {
    n += 1;
    const id = `01900000-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
    await sql`INSERT INTO alert.rules (id, principal_id, kind, subject, condition, delivery, schema_version)
      VALUES (${id}, ${P}, ${kind}, ${SUBJECT}, '{}', ${JSON.stringify(delivery)}::jsonb, 1)`.execute(stack.owner);
    return id;
  };
  const count = async (table: string) =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.raw(table)}`.execute(stack.owner)).rows[0]?.n);

  beforeAll(async () => {
    stack = await openStack();
    await sql
      .raw(`
      INSERT INTO network.chains (chain_no, caip2, slug, vm, name, confirmations, reorg_window, sign_window_ms, enabled)
        VALUES (1, 'eip155:8453', 'base', 'evm', 'Base', 1, 64, 20000, true);
      INSERT INTO dex.protocols (slug, name) VALUES ('uniswap', 'Uniswap');
      INSERT INTO dex.variants (protocol_id, slug, vm, family, pool_model, position_model, fee_kind, fees_accrue)
        VALUES (1, 'v3', 'evm', 'tick', 'contract', 'nft', 'fixed', 'claimable');
      INSERT INTO dex.deployments (chain_no, vm, variant_id, slug, official_source) VALUES (1, 'evm', 1, 'base', 'test');
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals, symbol, name) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18, 'AAA', 'Token A'),
        (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18, 'BBB', 'Token B');
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      INSERT INTO market.pool_cards (pool_id, chain_no, protocol_id, variant_id, base_token_id, quote_token_id, fee_ppb,
          spacing, has_hook, liquidity, as_of) VALUES (1, 1, 1, 1, 1, 2, 500000, 60, false, 'active', now());
      INSERT INTO market.positions (position_id, chain_no, variant_id, position_model, pool_id, position_ref, owner,
          status, range_lower, range_upper, liquidity, block_number) OVERRIDING SYSTEM VALUE
        VALUES (1, 1, 1, 'nft', 1, '\\x01', decode(repeat('04', 20), 'hex'), 'open', -60, 60, 1, 1);
      INSERT INTO users.principals (id) VALUES ('${P}');
      INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
        VALUES ('${P}', '${P}', 'evm', decode(repeat('04', 20), 'hex'), 'imported', 'imported');
      INSERT INTO portfolio.holdings (id, principal_id, wallet_id, position_id, status, opened_at)
        VALUES ('${H}', '${P}', '${P}', 1, 'open', '2026-01-01');
      INSERT INTO portfolio.valuations (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_state,
          block_number, as_of)
        VALUES ('${H}', '${P}', 1, 1, 0, true, 'unavailable', 1, now());`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('reads a position subject back to its stored identity and refuses what is not one', () => {
    expect(parsePositionSubject(SUBJECT)).toEqual({
      caip2: 'eip155:8453',
      protocol: 'uniswap',
      variant: 'v3',
      deployment: 'base',
      poolHex: `${'00'.repeat(19)}01`,
      refHex: '01',
    });
    expect(parsePositionSubject('position:base:uniswap:v3:base:0x01:256')?.refHex).toBe('0100');
    for (const bad of [
      'pool:a',
      'position:nowhere:u:v:d:0x01:1',
      'position:base:u:v:d:01:1',
      'position:base:u:v:d:0x01:x',
    ])
      expect(parsePositionSubject(bad)).toBeUndefined();
  });

  it('puts quiet hours across midnight and in the rule’s own zone', () => {
    const quiet = { from: '22:00', to: '07:00', timeZone: 'Asia/Jakarta' };
    expect(inQuietHours(quiet, new Date('2027-01-10T16:00:00Z'))).toBe(true); // 23:00 in Jakarta
    expect(inQuietHours(quiet, new Date('2027-01-10T00:00:00Z'))).toBe(false); // 07:00, the end is open
    expect(inQuietHours(null, T0)).toBe(false);
  });

  it('stores a baseline first, then one notification per crossing, and none when the pass repeats', async () => {
    const out = await rule('out-of-range');
    const back = await rule('back-in-range', {
      channels: ['inbox', 'telegram'],
      cooldownSeconds: 0,
      quietHours: null,
      digest: 'off',
    });
    expect(await run(at(0))).toMatchObject({ rules: 2, crossings: 0, notified: 0 });
    expect(await count('alert.range_state')).toBe(2);
    await sql`UPDATE portfolio.valuations SET in_range = false WHERE holding_id = ${H}`.execute(stack.owner);
    expect(await run(at(10))).toMatchObject({ crossings: 0, notified: 0 });
    await setRange(false);
    await sql`UPDATE market.positions SET owner = decode(repeat('05', 20), 'hex')`.execute(stack.owner);
    expect(await run(at(20))).toMatchObject({ crossings: 0, notified: 0 });
    await sql`UPDATE market.positions SET owner = (SELECT address FROM wallet.wallets WHERE id = ${P})`.execute(
      stack.owner,
    );
    expect(await run(at(60))).toMatchObject({ crossings: 1, notified: 1 });
    expect(await run(at(120))).toMatchObject({ crossings: 0, notified: 0 });
    await setRange(true);
    // A position that cannot be confirmed is not judged; it is once its rows are stored and agree.
    for (const [missing, stored] of [
      ['UPDATE market.positions SET liquidity = NULL', 'UPDATE market.positions SET liquidity = 1'],
      ['UPDATE market.pool_cards SET variant_id = 9', 'UPDATE market.pool_cards SET variant_id = 1'],
      ['UPDATE wallet.wallets SET removed_at = now()', 'UPDATE wallet.wallets SET removed_at = NULL'],
      ["UPDATE asset.tokens SET name = ''", "UPDATE asset.tokens SET name = 'Token'"],
      [
        'DELETE FROM portfolio.valuations',
        `INSERT INTO portfolio.valuations (holding_id, principal_id, amount0, amount1, pool_tick, in_range, value_state,
           block_number, as_of) VALUES ('${H}', '${P}', 1, 1, 0, true, 'unavailable', 1, now())`,
      ],
    ] as const) {
      await sql.raw(missing).execute(stack.owner);
      expect(await run(at(130)), missing).toMatchObject({ crossings: 0, notified: 0 });
      await sql.raw(stored).execute(stack.owner);
    }
    expect(await run(at(180))).toMatchObject({ crossings: 1, notified: 1 });
    const { rows } = await sql<{ rule_id: string; kind: string; title: string }>`
      SELECT rule_id::text, kind, title FROM alert.notifications ORDER BY created_at`.execute(stack.owner);
    expect(rows).toEqual([
      { rule_id: out, kind: 'out-of-range', title: 'A position left its range' },
      { rule_id: back, kind: 'back-in-range', title: 'A position is back in its range' },
    ]);
    // Only the rule that asked for Telegram has a delivery, pending, with its message.
    const deliveries = await sql<{ status: string; message: { kind: string; text: string } }>`
      SELECT status, message FROM alert.deliveries`.execute(stack.owner);
    expect(deliveries.rows).toEqual([
      { status: 'pending', message: { kind: 'alert', text: 'A position is back in its range', href: '/positions' } },
    ]);
  });

  it('keeps a muted rule and a rule inside its cooldown quiet while their baseline moves', async () => {
    await sql
      .raw(
        'DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state; DELETE FROM alert.rules',
      )
      .execute(stack.owner);
    await setRange(true);
    const muted = await rule('out-of-range');
    const cooling = await rule('out-of-range', {
      channels: ['inbox'],
      cooldownSeconds: 3600,
      quietHours: null,
      digest: 'off',
    });
    await sql`UPDATE alert.rules SET muted_until = ${at(10_000)} WHERE id = ${muted}`.execute(stack.owner);
    await sql`UPDATE alert.rules SET last_fired_at = ${at(0)} WHERE id = ${cooling}`.execute(stack.owner);
    await run(at(100));
    await setRange(false);
    expect(await run(at(200))).toMatchObject({ crossings: 2, notified: 0 });
    expect(await count('alert.notifications')).toBe(0);
  });

  it('fires a near-edge rule when the price comes within its share of the range width of an end, once', async () => {
    await sql
      .raw(
        'DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state; DELETE FROM alert.rules',
      )
      .execute(stack.owner);
    const setTick = (tick: number, inRange = true) =>
      sql`UPDATE portfolio.valuations SET pool_tick = ${tick}, in_range = ${inRange} WHERE holding_id = ${H}`.execute(
        stack.owner,
      );
    await setTick(0);
    const near = await rule('near-edge');
    await sql`UPDATE alert.rules SET condition = '{"thresholdPercent":"10"}' WHERE id = ${near}`.execute(stack.owner);
    expect(await run(at(400))).toMatchObject({ crossings: 0, notified: 0 });
    await setTick(40); // 20 ticks from the end of a 120-tick range: 16.7%, farther than 10%
    expect(await run(at(460))).toMatchObject({ notified: 0 });
    await setTick(55); // 5 ticks: 4.2%
    expect(await run(at(520))).toMatchObject({ crossings: 1, notified: 1 });
    expect(await run(at(580))).toMatchObject({ crossings: 0, notified: 0 });
    await setTick(100, false); // out of range is not near an edge
    expect(await run(at(640))).toMatchObject({ notified: 0 });
    await setTick(0);
    await setRange(true);
  });

  it('reads a pool subject, and fires a source-stale rule once when its chain head goes stale', async () => {
    expect(parsePoolSubject(`pool:base:uniswap:v3:base:0x${'00'.repeat(19)}01`)).toMatchObject({
      caip2: 'eip155:8453',
    });
    expect(parsePoolSubject('pool:base:uniswap:v3:base:01')).toBeUndefined();
    await sql
      .raw(
        'DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state; DELETE FROM alert.rules',
      )
      .execute(stack.owner);
    await sql`INSERT INTO network.heads (chain_no, latest_block, updated_at) VALUES (1, 1, ${at(0)})
      ON CONFLICT (chain_no) DO UPDATE SET updated_at = excluded.updated_at`.execute(stack.owner);
    const id = '01900000-0000-7000-8000-000000000199';
    await sql`INSERT INTO alert.rules (id, principal_id, kind, subject, condition, delivery, schema_version)
      VALUES (${id}, ${P}, 'source-stale', ${`pool:base:uniswap:v3:base:0x${'00'.repeat(19)}01`}, '{}',
        '{"channels":["inbox"],"cooldownSeconds":0,"quietHours":null,"digest":"off"}', 1)`.execute(stack.owner);
    expect(await run(at(100))).toMatchObject({ rules: 1, notified: 0 }); // fresh: baseline
    expect(await run(at(200))).toMatchObject({ notified: 0 });
    expect(await run(at(400))).toMatchObject({ crossings: 1, notified: 1 }); // 400 s old, past 300
    expect(await run(at(460))).toMatchObject({ crossings: 0, notified: 0 });
    await sql`UPDATE network.heads SET updated_at = ${at(470)} WHERE chain_no = 1`.execute(stack.owner);
    expect(await run(at(480))).toMatchObject({ notified: 0 }); // fresh again, re-armed
    const kinds = await sql<{ kind: string }>`SELECT kind FROM alert.notifications`.execute(stack.owner);
    expect(kinds.rows).toEqual([{ kind: 'source-stale' }]);
  });

  it('leaves a rule whose position has no valuation alone, and is silent for a subject it cannot read', async () => {
    await sql
      .raw(
        'DELETE FROM alert.deliveries; DELETE FROM alert.notifications; DELETE FROM alert.range_state; DELETE FROM alert.rules',
      )
      .execute(stack.owner);
    await sql`INSERT INTO alert.rules (principal_id, kind, subject, condition, delivery, schema_version)
      VALUES (${P}, 'out-of-range', 'position:solana:raydium:clmm:main:abc:def', '{}', '{}', 1)`.execute(stack.owner);
    expect(await run(at(300))).toMatchObject({ rules: 1, unresolved: 1, crossings: 0, notified: 0 });
    expect(await count('alert.range_state')).toBe(0);
  });
});
