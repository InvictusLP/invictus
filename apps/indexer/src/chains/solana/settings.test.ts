import { describe, expect, it } from 'vitest';
import { defaultSolanaSettings, solanaSettingsSchema } from './settings.ts';

describe('solanaSettingsSchema', () => {
  it('accepts the defaults, which carry the swap source budget', () => {
    expect(solanaSettingsSchema.parse(defaultSolanaSettings)).toEqual(defaultSolanaSettings);
    expect(defaultSolanaSettings).toMatchObject({ swapPage: 100, swapPages: 3, swapConcurrency: 4 });
    expect(defaultSolanaSettings).toMatchObject({ depthMaxArrays: 64, depthRefreshMs: 60_000 });
  });

  it.each([
    ['a page past what the RPC answers', { swapPage: 1_001 }],
    ['no page', { swapPages: 0 }],
    ['an unbounded number of pages', { swapPages: 21 }],
    ['no retry attempts', { swapAttempts: 0 }],
    ['unbounded retry attempts', { swapAttempts: 21 }],
    ['no retry delay', { swapRetryMs: 0 }],
    ['no concurrency', { swapConcurrency: 0 }],
    ['no depth arrays', { depthMaxArrays: 0 }],
    ['unbounded depth arrays', { depthMaxArrays: 2_001 }],
    ['a depth refresh below a second', { depthRefreshMs: 999 }],
    ['an unknown key', { swapRate: 1 }],
  ])('refuses %s', (_name, change) => {
    expect(solanaSettingsSchema.safeParse({ ...defaultSolanaSettings, ...change }).success).toBe(false);
  });
});
