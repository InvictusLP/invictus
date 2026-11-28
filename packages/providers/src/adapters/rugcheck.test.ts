import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { rugcheckSecurity } from './rugcheck.ts';

const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

describe('rugcheckSecurity', () => {
  it('reads the named risks that are one of our checks and the locked share, from a recorded answer', async () => {
    const deps = fakeDeps({ body: fixture('rugcheck-summary-solana') });
    const { reading, cost } = await rugcheckSecurity(deps, 'solana', MINT);
    expect(deps.urls).toEqual([`https://api.rugcheck.xyz/v1/tokens/${MINT}/report/summary`]);
    expect(cost).toBe(1);
    expect(reading).toEqual({
      value: { checks: [{ check: 'metadata-mutable', risk: 'caution' }], lockedLiquidityPercent: '18.269180' },
      source: 'rugcheck',
      observedAt: 1_793_000_000,
    });
  });

  it('is unavailable when the answer names no check of ours and a zero locked share, never a pass', async () => {
    const { reading } = await rugcheckSecurity(
      fakeDeps({ body: fixture('rugcheck-summary-solana-empty') }),
      'solana',
      MINT,
    );
    expect(reading).toEqual({ unavailable: 'provider has no figure for the token' });
  });

  it('leaves out a risk it has not met in a recorded answer', async () => {
    const body = JSON.stringify({ risks: [{ name: 'Single holder ownership', level: 'danger' }], lpLockedPct: 50 });
    const { reading } = await rugcheckSecurity(fakeDeps({ body }), 'solana', MINT);
    expect(reading).toMatchObject({ value: { checks: [], lockedLiquidityPercent: '50.000000' } });
  });

  it('refuses a malformed answer, a rate limit, another chain and makes no call for it', async () => {
    expect((await rugcheckSecurity(fakeDeps({ body: '{"lpLockedPct":"x"}' }), 'solana', MINT)).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    expect((await rugcheckSecurity(fakeDeps({ status: 429 }), 'solana', MINT)).reading).toEqual({
      unavailable: 'rate limited',
    });
    const deps = fakeDeps({ body: '{}' });
    expect((await rugcheckSecurity(deps, 'base', MINT)).reading).toEqual({
      unavailable: 'provider covers Solana only',
    });
    expect(deps.urls).toEqual([]);
  });
});
