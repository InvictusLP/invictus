import { describe, expect, it } from 'vitest';
import { poolPartsOf, poolRoute } from './routes';

const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'main',
  poolKey: { value: '0xAbC' },
};

describe('the pool shell reads its pool from the path', () => {
  it('as the link to the pool wrote it, decoded', () => {
    expect(poolPartsOf(poolRoute(pool))).toEqual(['base', 'uniswap', 'v3', 'main', '0xAbC']);
    expect(poolPartsOf(poolRoute({ ...pool, deployment: 'a/b c' }))).toEqual([
      'base',
      'uniswap',
      'v3',
      'a/b c',
      '0xAbC',
    ]);
    expect(poolPartsOf('/pool/base/uniswap/v3/main/0xAbC/')).toEqual(['base', 'uniswap', 'v3', 'main', '0xAbC']);
  });

  it('as nothing for the bare shell, another page, or a path that does not decode', () => {
    for (const path of ['/pool/', '/pool', '/portfolio/', '/pool/%E0%A4%A']) expect(poolPartsOf(path)).toEqual([]);
  });
});
