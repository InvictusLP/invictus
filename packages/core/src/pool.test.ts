import { describe, expect, it } from 'vitest';
import { formatPoolId, parsePoolId, poolId } from './pool.ts';

const factory = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const pool = '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640';
const v4Id = `0x${'Ab'.repeat(32)}`;

describe('pool identity (ADR-0045)', () => {
  it('round-trips through its text form, normalized', () => {
    const id = poolId({ chain: 'eip155:4663', protocol: 'uniswap', variant: 'v3', deployment: factory, key: pool });
    const text = formatPoolId(id);
    expect(text).toBe(`eip155:4663/uniswap/v3/${factory.toLowerCase()}/${pool.toLowerCase()}`);
    expect(parsePoolId(text)).toEqual(id);
  });

  it('keys a Uniswap v4 pool by its 32-byte id', () => {
    const id = poolId({ chain: 'eip155:4663', protocol: 'uniswap', variant: 'v4', deployment: factory, key: v4Id });
    expect(id.key).toBe(v4Id.toLowerCase());
  });

  it('reads Solana pools with Solana addresses', () => {
    const program = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
    const key = 'So11111111111111111111111111111111111111112';
    const id = poolId({
      chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      protocol: 'meteora',
      variant: 'dlmm',
      deployment: program,
      key,
    });
    expect(parsePoolId(formatPoolId(id))).toEqual(id);
    expect(() => poolId({ ...id, chain: id.chain, key: v4Id })).toThrow(SyntaxError);
  });

  it('refuses malformed parts', () => {
    expect(() => parsePoolId('eip155:1/uniswap/v3')).toThrow(SyntaxError);
    expect(() =>
      poolId({ chain: 'eip155:1', protocol: 'Uniswap', variant: 'v3', deployment: factory, key: pool }),
    ).toThrow(SyntaxError);
    expect(() =>
      poolId({ chain: 'eip155:1', protocol: 'uniswap', variant: 'v 3', deployment: factory, key: pool }),
    ).toThrow(SyntaxError);
    expect(() =>
      poolId({ chain: 'eip155:1', protocol: 'uniswap', variant: 'v3', deployment: 'nope', key: pool }),
    ).toThrow(SyntaxError);
  });
});
