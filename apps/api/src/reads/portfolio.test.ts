import { describe, expect, it } from 'vitest';
import { percentOf, positionIdOf, storedUsd } from './portfolio.ts';

const row = { caip2: 'eip155:8453', protocol: 'uniswap', variant: 'v3', deployment: 'base' };
const pool = Buffer.from('11'.repeat(20), 'hex');

describe('positionIdOf', () => {
  it('names an EVM position by its pool and its token number in decimal', () => {
    const id = positionIdOf({ ...row, pool_ref: pool, position_ref: Buffer.from('0100', 'hex') });
    expect(id).toBe(`base:uniswap:v3:base:0x${'11'.repeat(20)}:256`);
  });

  it('holds no colon inside a part', () => {
    const id = positionIdOf({ ...row, pool_ref: pool, position_ref: Buffer.from('2a', 'hex') });
    expect(id.split(':')).toHaveLength(6);
  });
});

describe('percentOf', () => {
  it('is the part over the whole in percent, to four places toward zero', () => {
    expect(percentOf('1', '3', 7)).toEqual({ status: 'exact', value: '33.3333', observedAt: 7 });
    expect(percentOf('-1', '3', 7)).toMatchObject({ value: '-33.3333' });
    expect(percentOf('0', '3', 7)).toMatchObject({ value: '0.0000' });
  });

  it('is unavailable, never zero, without a figure or without capital', () => {
    expect(percentOf(null, '3', 7)).toMatchObject({ status: 'unavailable' });
    expect(percentOf('1', null, 7)).toMatchObject({ status: 'unavailable' });
    expect(percentOf('1', '0', 7)).toMatchObject({ status: 'unavailable', reason: 'no capital to compare to' });
  });
});

describe('storedUsd', () => {
  it('keeps a stored value as written and states a missing one with its reason', () => {
    expect(storedUsd('1.50', 9, 'x')).toEqual({ status: 'exact', value: '1.50', observedAt: 9 });
    expect(storedUsd(null, 9, 'not valued')).toEqual({ status: 'unavailable', reason: 'not valued' });
  });
});
