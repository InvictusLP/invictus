import { createChainId, createPoolIdentity, createTokenIdentity } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import { registerPool } from './pool.ts';
import type { AssetRef } from './token.ts';

const chain = 'eip155:1' as const;
const factory = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const token = (value: string) => createTokenIdentity({ kind: 'address', chain, value });
const usdc = token('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
const weth = token('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2');
const poolAddress = '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640';
const pool = createPoolIdentity({
  chain,
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'main',
  poolKey: { kind: 'address', value: poolAddress },
});
const isDeployment = (p: typeof pool, a: string) =>
  (p.chain as string) === chain && p.deployment === 'main' && a.toLowerCase() === factory.toLowerCase();
const native: AssetRef = { kind: 'native', chain: createChainId(chain) };
const announce = (tokens: readonly [AssetRef, AssetRef], over = {}) => ({
  chain,
  emitter: factory,
  pool,
  tokens,
  ...over,
});

describe('registerPool', () => {
  it('registers a pool of the native asset under its own reference', () => {
    expect(registerPool(announce([native, usdc]), isDeployment)).toEqual({ ok: true, pool, tokens: [native, usdc] });
  });

  it('refuses the native asset twice, and keeps it apart from its wrapped twin', () => {
    expect(registerPool(announce([native, native]), isDeployment)).toEqual({ ok: false, reason: 'identical_tokens' });
    expect(registerPool(announce([native, weth]), isDeployment).ok).toBe(true);
  });

  it('registers a pool from an event of a known deployment', () => {
    expect(registerPool(announce([usdc, weth]), isDeployment)).toEqual({
      ok: true,
      pool,
      tokens: [usdc, weth],
    });
  });

  it('P1: refuses a lookalike contract emitting the real signature', () => {
    const forged = { emitter: '0x0000000000000000000000000000000000000bad' };
    expect(registerPool(announce([usdc, weth], forged), isDeployment)).toEqual({
      ok: false,
      reason: 'unknown_emitter',
    });
  });

  it('refuses a pool whose deployment label does not belong to the emitter', () => {
    const other = createPoolIdentity({
      chain,
      protocol: 'uniswap',
      variant: 'v3',
      deployment: 'fork',
      poolKey: { kind: 'address', value: poolAddress },
    });
    expect(registerPool(announce([usdc, weth], { pool: other }), isDeployment)).toEqual({
      ok: false,
      reason: 'unknown_emitter',
    });
  });

  it('P3: refuses equal tokens, in any letter case', () => {
    const same = token(usdc.value.toLowerCase());
    expect(registerPool(announce([usdc, same]), isDeployment)).toEqual({
      ok: false,
      reason: 'identical_tokens',
    });
  });

  it('P3: refuses a token equal to the pool', () => {
    expect(registerPool(announce([usdc, token(poolAddress)]), isDeployment)).toEqual({
      ok: false,
      reason: 'token_is_pool',
    });
  });

  it('refuses a token on another chain than the pool', () => {
    const other = createTokenIdentity({ kind: 'address', chain: 'eip155:8453', value: weth.value });
    expect(registerPool(announce([usdc, other]), isDeployment)).toEqual({
      ok: false,
      reason: 'chain_mismatch',
    });
  });
});
