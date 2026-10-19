import { describe, expect, it } from 'vitest';
import { aged, isKnown, unavailable } from './value.ts';

// ADR-0105's price limits: fresh for 60 s, stale up to 900 s.
const limits = { freshMs: 60_000, staleMs: 900_000 };
const observed = { value: 42n, source: 'reference routes', at: 1_000_000 };

describe('value states (ADR-0024)', () => {
  it('is exact while fresh, stale with its age, then unavailable, never a silent zero', () => {
    expect(aged(observed, observed.at + 59_999, limits)).toEqual({ state: 'exact', ...observed });
    expect(aged(observed, observed.at + 60_000, limits)).toEqual({ state: 'stale', ageMs: 60_000, ...observed });
    expect(aged(observed, observed.at + 900_000, limits)).toEqual({
      state: 'unavailable',
      reason: 'older than 900000 ms',
    });
  });

  it('treats an observation from the future as fresh, not as negative age', () => {
    expect(aged(observed, observed.at - 5_000, limits).state).toBe('exact');
  });

  it('lets only exact and stale values be used as numbers', () => {
    expect(isKnown(aged(observed, observed.at, limits))).toBe(true);
    expect(isKnown(aged(observed, observed.at + 61_000, limits))).toBe(true);
    expect(isKnown(unavailable('chain halted'))).toBe(false);
    expect(isKnown({ state: 'disputed', values: [observed, { ...observed, value: 43n }] })).toBe(false);
  });
});
