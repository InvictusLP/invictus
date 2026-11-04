import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { honeypotSecurity } from './honeypot.ts';

describe('honeypotSecurity', () => {
  it('maps the verdict and the measured taxes', async () => {
    const deps = fakeDeps({ body: fixture('honeypot-is-is-honeypot-bsc') });
    const { reading, cost } = await honeypotSecurity(deps, 'bsc', '0xabc');
    expect(deps.urls).toEqual(['https://api.honeypot.is/v2/IsHoneypot?address=0xabc&chainID=56']);
    expect(cost).toBe(1);
    expect(reading).toEqual({
      value: { checks: [{ check: 'honeypot', risk: 'none' }], buyTaxPercent: '0.000000', sellTaxPercent: '0.000000' },
      source: 'honeypot',
      observedAt: 1_793_000_000,
    });
  });

  it('reports a honeypot as danger', async () => {
    const body = JSON.stringify({
      simulationSuccess: true,
      honeypotResult: { isHoneypot: true },
      simulationResult: { buyTax: 0.5, sellTax: 99 },
    });
    const { reading } = await honeypotSecurity(fakeDeps({ body }), 'base', '0xabc');
    expect(reading).toMatchObject({
      value: { checks: [{ check: 'honeypot', risk: 'danger' }], sellTaxPercent: '99.000000' },
    });
  });

  it('says nothing when the simulation did not complete, rather than pass the token', async () => {
    const body = JSON.stringify({ simulationSuccess: false });
    const { reading } = await honeypotSecurity(fakeDeps({ body }), 'ethereum', '0xabc');
    expect(reading).toEqual({ unavailable: 'simulation did not complete' });
  });

  it.each(['arc', 'robinhood', 'hyperevm', 'solana'] as const)('makes no call on %s', async (chain) => {
    const deps = fakeDeps({ status: 400, body: fixture('honeypot-is-is-honeypot-arc') });
    expect(await honeypotSecurity(deps, chain, '0xabc')).toEqual({
      reading: { unavailable: 'chain not covered by this provider' },
      cost: 0,
    });
    expect(deps.urls).toEqual([]);
  });
});
