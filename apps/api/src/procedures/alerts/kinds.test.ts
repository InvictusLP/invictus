import { describe, expect, it } from 'vitest';
import { checkCondition, subjectOf, subjectText } from './kinds.ts';

describe('alert kinds', () => {
  it('needs exactly the condition fields of its kind', () => {
    expect(() => checkCondition('near-edge', { thresholdPercent: '5' })).not.toThrow();
    expect(() => checkCondition('out-of-range', {})).not.toThrow();
    expect(() => checkCondition('near-edge', {})).toThrow('needs exactly');
    expect(() => checkCondition('out-of-range', { thresholdPercent: '5' })).toThrow('needs exactly');
    expect(() => checkCondition('price-level', { levelUsd: '1' })).toThrow('needs exactly');
    expect(() => checkCondition('nonsense', {})).toThrow('Unknown kind');
  });

  it('stores a subject as type:id, the account as null, and refuses one the kind is not about', () => {
    expect(subjectText('out-of-range', { type: 'position', id: 'abc' })).toBe('position:abc');
    expect(subjectText('new-login', null)).toBeNull();
    expect(subjectText('new-pool', { type: 'account', id: 'self' })).toBeNull();
    expect(() => subjectText('out-of-range', { type: 'pool', id: 'x' })).toThrow('not about a pool');
    expect(() => subjectText('out-of-range', null)).toThrow('not about a account');
    expect(() => subjectText('funds-moved', { type: 'wallet', id: 'a b' })).toThrow('space');
    expect(() => subjectText('out-of-range', { type: 'trader', id: 'x' })).toThrow('not about a trader');
  });

  it('reads a stored subject back', () => {
    expect(subjectOf('pool:eip155:1:uniswap:v3:main:0xabc')).toEqual({
      type: 'pool',
      id: 'eip155:1:uniswap:v3:main:0xabc',
    });
    expect(subjectOf(null)).toBeNull();
  });
});
