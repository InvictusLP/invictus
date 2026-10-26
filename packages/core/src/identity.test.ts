import { describe, expect, it } from 'vitest';
import { createChainId } from './chain/identity.ts';
import { createPoolIdentity, poolIdentitiesEqual } from './pool/identity.ts';
import { createTokenIdentity, tokenIdentitiesEqual } from './token/identity.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const ADDRESS = '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640';

describe('chain id', () => {
  it('accepts CAIP-2 ids of EVM and Solana', () => {
    expect(createChainId('eip155:8453')).toBe('eip155:8453');
    expect(createChainId(SOLANA)).toBe(SOLANA);
  });

  it.each(['eip155:01', 'eip155:', 'cosmos:hub', ' eip155:1', 'solana:short'])('refuses %j', (text) => {
    expect(() => createChainId(text)).toThrow(TypeError);
  });
});

describe('pool identity', () => {
  const base = { chain: 'eip155:1', protocol: 'uniswap', variant: 'v3', deployment: 'mainnet' } as const;

  it('lowercases an EVM address and compares by value', () => {
    const left = createPoolIdentity({ ...base, poolKey: { kind: 'address', value: ADDRESS } });
    const right = createPoolIdentity({ ...base, poolKey: { kind: 'address', value: ADDRESS.toLowerCase() } });
    expect(left.poolKey.value).toBe(ADDRESS.toLowerCase());
    expect(poolIdentitiesEqual(left, right)).toBe(true);
  });

  it('refuses the zero address, a bad label and a key of the wrong chain', () => {
    expect(() => createPoolIdentity({ ...base, poolKey: { kind: 'address', value: `0x${'0'.repeat(40)}` } })).toThrow(
      TypeError,
    );
    expect(() =>
      createPoolIdentity({ ...base, protocol: 'Uniswap', poolKey: { kind: 'address', value: ADDRESS } }),
    ).toThrow(TypeError);
    expect(() =>
      createPoolIdentity({
        ...base,
        poolKey: { kind: 'account', value: 'So11111111111111111111111111111111111111112' },
      } as never),
    ).toThrow(TypeError);
  });

  it('accepts a Solana pool account', () => {
    const pool = createPoolIdentity({
      chain: SOLANA,
      protocol: 'meteora',
      variant: 'dlmm',
      deployment: 'mainnet',
      poolKey: { kind: 'account', value: 'So11111111111111111111111111111111111111112' },
    });
    expect(pool.poolKey.kind).toBe('account');
  });
});

describe('token identity', () => {
  it('matches the kind to the chain', () => {
    const token = createTokenIdentity({ kind: 'address', chain: 'eip155:1', value: ADDRESS });
    expect(
      tokenIdentitiesEqual(token, createTokenIdentity({ kind: 'address', chain: 'eip155:1', value: ADDRESS })),
    ).toBe(true);
    expect(() => createTokenIdentity({ kind: 'mint', chain: 'eip155:1', value: ADDRESS } as never)).toThrow(TypeError);
  });
});
