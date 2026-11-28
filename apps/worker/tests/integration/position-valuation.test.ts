import { tickToSqrtPrice } from '@invictus/protocols';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { positionAmounts, valueOpenHoldings } from '../../src/jobs/position-valuation.ts';
import { openStack, type Stack } from '../fakes/stack.ts';

const P = '01900000-0000-7000-8000-00000000000a';
const H = '01900000-0000-7000-8000-00000000000b';
const NOW = new Date('2027-01-10T00:00:00Z');
const L = 10n ** 18n;

describe('position valuation', () => {
  let stack: Stack;
  const run = () => valueOpenHoldings(stack.as('worker'), NOW, 1);
  const row = async () =>
    (
      await sql<{
        amount0: string;
        amount1: string;
        in_range: boolean;
        value_usd: string | null;
        value_state: string;
      }>`SELECT amount0::text, amount1::text, in_range, value_usd::text, value_state
         FROM portfolio.valuations WHERE holding_id = ${H}`.execute(stack.owner)
    ).rows[0];
  const setPool = (tick: number) =>
    sql`UPDATE market.pool_state SET tick = ${tick}, sqrt_price = ${tickToSqrtPrice(tick).toString()}::numeric,
      block_number = 7 WHERE pool_id = 1`.execute(stack.owner);
  const setPrice = (token: number, price: string | null, state: string) =>
    sql`INSERT INTO asset.prices (token_id, price_usd, state, observed_at)
      VALUES (${token}, ${price}::numeric, ${state}, now())
      ON CONFLICT (token_id) DO UPDATE SET price_usd = excluded.price_usd, state = excluded.state`.execute(stack.owner);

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
      INSERT INTO asset.tokens (chain_no, vm, standard, address, decimals) VALUES
        (1, 'evm', 'erc20', decode(repeat('11', 20), 'hex'), 18), (1, 'evm', 'erc20', decode(repeat('22', 20), 'hex'), 18);
      INSERT INTO market.pairs (chain_no, token_a_id, token_b_id, quote_token_id, reason, confidence, registry_version)
        VALUES (1, 1, 2, 2, 'address_order', 'high', 1);
      INSERT INTO market.pools (chain_no, variant_id, family, pool_model, deployment_id, pool_ref, pair_id, token0_id,
          token1_id, fee_kind, fee_ppb, tick_spacing)
        VALUES (1, 1, 'tick', 'contract', 1, decode(lpad('1', 40, '0'), 'hex'), 1, 1, 2, 'fixed', 500000, 60);
      INSERT INTO market.pool_state (pool_id, block_number, block_time, sqrt_price, tick, liquidity)
        VALUES (1, 6, now(), ${tickToSqrtPrice(0)}, 0, 1);
      INSERT INTO market.positions (position_id, chain_no, variant_id, position_model, pool_id, position_ref, owner,
          status, range_lower, range_upper, liquidity, block_number) OVERRIDING SYSTEM VALUE
        VALUES (1, 1, 1, 'nft', 1, '\\x01', decode(repeat('04', 20), 'hex'), 'open', -60, 60, ${L}, 1);
      INSERT INTO users.principals (id) VALUES ('${P}');
      INSERT INTO wallet.wallets (id, principal_id, vm, address, kind, origin)
        VALUES ('${P}', '${P}', 'evm', decode(repeat('04', 20), 'hex'), 'imported', 'imported');
      INSERT INTO portfolio.holdings (id, principal_id, wallet_id, position_id, status, opened_at)
        VALUES ('${H}', '${P}', '${P}', 1, 'open', '2026-01-01');`)
      .execute(stack.owner);
  }, 120_000);
  afterAll(() => stack.close());

  it('covers the whole range with one token below it and the other above it', () => {
    expect(positionAmounts(tickToSqrtPrice(-100), -60, 60, L).amount1).toBe(0n);
    expect(positionAmounts(tickToSqrtPrice(-100), -60, 60, L).amount0).toBeGreaterThan(0n);
    expect(positionAmounts(tickToSqrtPrice(100), -60, 60, L).amount0).toBe(0n);
    expect(positionAmounts(tickToSqrtPrice(100), -60, 60, L).amount1).toBeGreaterThan(0n);
  });

  it('values an in-range holding exactly from the stored price and writes the same row twice', async () => {
    await setPrice(1, '2', 'exact');
    await setPrice(2, '3', 'exact');
    expect(await run()).toEqual({ valued: 1, skipped: 0, dropped: 0 });
    const first = await row();
    // At tick 0 with a symmetric range both legs hold L · (1 − 1.0001^-30), about 2.9955e15 base units.
    expect(Number(first?.amount0)).toBeGreaterThan(2.99e15);
    expect(Number(first?.amount0)).toBeLessThan(3.0e15);
    expect(first).toMatchObject({ in_range: true, value_state: 'exact' });
    const { amount0, amount1 } = positionAmounts(tickToSqrtPrice(0), -60, 60, L);
    const exact = await sql<{
      same: boolean;
    }>`SELECT value_usd = (amount0 * 2 + amount1 * 3)::numeric / 10::numeric ^ 18 AS same
      FROM portfolio.valuations WHERE holding_id = ${H}`.execute(stack.owner);
    expect(exact.rows[0]?.same).toBe(true);
    expect(amount0 + amount1).toBe(BigInt(first?.amount0 ?? 0) + BigInt(first?.amount1 ?? 0));
    await run();
    expect(await row()).toEqual(first);
  });

  it('holds one token and is out of range below the range; a stale price makes it stale; a missing one, unavailable', async () => {
    await setPool(-100);
    await run();
    expect(await row()).toMatchObject({ amount1: '0', in_range: false, value_state: 'exact' });
    await setPrice(1, '2', 'stale');
    await run();
    expect((await row())?.value_state).toBe('stale');
    // The price of the token it does not hold does not matter; the one it holds, missing, leaves no value at all.
    await setPrice(2, null, 'unavailable');
    await run();
    expect((await row())?.value_state).toBe('stale');
    await setPrice(1, null, 'unavailable');
    await run();
    expect(await row()).toMatchObject({ value_usd: null, value_state: 'unavailable' });
    await setPrice(1, '2', 'disputed');
    await run();
    expect(await row()).toMatchObject({ value_usd: null, value_state: 'unavailable' });
  });

  it('drops the row of a closed holding', async () => {
    await sql`UPDATE portfolio.holdings SET status = 'closed', closed_at = now() WHERE id = ${H}`.execute(stack.owner);
    expect(await run()).toMatchObject({ valued: 0, dropped: 1 });
    expect(await row()).toBeUndefined();
  });
});
