import { ALERT_KINDS } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_KINDS,
  BLANK,
  conditionOf,
  conditionText,
  FIELDS,
  KIND_LABEL,
  SUBJECT_KINDS,
  subjectText,
} from './rules';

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

describe('the condition of a new rule', () => {
  const form = { ...BLANK, thresholdPercent: '5', levelUsd: '1.25' };

  it('sends only the fields of the kind', () => {
    expect(conditionOf('out-of-range', form)).toEqual({});
    expect(conditionOf('near-edge', form)).toEqual({ thresholdPercent: '5' });
    expect(conditionOf('price-level', form)).toEqual({ levelUsd: '1.25', direction: 'either' });
    expect(conditionOf('pool-metric', form)).toEqual({ metric: 'fee-apr', thresholdPercent: '5', windowSeconds: 3600 });
  });

  it.each(['', '0', '0.0', '-1', '1e3', '1,5', ' 5', 'abc'])('refuses %j as a number', (text) => {
    expect(conditionOf('near-edge', { ...form, thresholdPercent: text })).toBeNull();
    expect(conditionOf('price-level', { ...form, levelUsd: text })).toBeNull();
  });

  it('offers only kinds the screen can fill in', () => {
    for (const kinds of Object.values(SUBJECT_KINDS)) for (const kind of kinds) expect(KIND_LABEL[kind]).toBeDefined();
    // A kind with fields is one the form knows; the others take none.
    for (const kind of SUBJECT_KINDS.pool) expect(FIELDS[kind]).toBeDefined();
  });
});
