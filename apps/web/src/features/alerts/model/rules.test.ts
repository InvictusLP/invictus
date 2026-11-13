import { ALERT_KINDS } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_KINDS, conditionText, KIND_LABEL, subjectText } from './rules';

describe('rule words', () => {
  it('names every kind of the contract', () => expect(Object.keys(KIND_LABEL).sort()).toEqual([...ALERT_KINDS].sort()));

  it('offers only kinds that are about the account and take no condition', () =>
    expect(ACCOUNT_KINDS).toEqual(['new-login', 'key-export', 'transaction']));

  it('says a condition as a phrase, and nothing for none', () => {
    expect(conditionText({})).toBeNull();
    expect(conditionText({ thresholdPercent: '5', windowSeconds: 3600 })).toBe('5% · in an hour');
    expect(conditionText({ levelUsd: '1.5', direction: 'either' })).toBe('either way · $1.5');
    expect(conditionText({ metric: 'fee-apr', thresholdPercent: '20', windowSeconds: 86_400 })).toBe(
      'fee APR · 20% · in a day',
    );
  });

  it('says what a rule is about', () => {
    expect(subjectText(null)).toBe('Your account');
    expect(subjectText({ type: 'pool', id: 'a/b' })).toBe('pool a/b');
  });
});
