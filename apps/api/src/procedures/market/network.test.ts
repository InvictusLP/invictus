import { describe, expect, it } from 'vitest';
import { networkStatus } from './network.ts';

const base = {
  caip2: 'eip155:8453',
  symbol: 'ETH',
  price: '3500.25',
  price_state: 'exact',
  price_reason: null,
  price_at: '1000',
  gas: '0.01',
  gas_at: '1000',
};

describe('networkStatus', () => {
  it('marks a figure stale past the bound and exact within it', () => {
    const [chain] = networkStatus([{ ...base, gas_at: '800' }], [], 1000, 120).chains;
    expect(chain?.native.priceUsd.status).toBe('exact');
    expect(chain?.gasUsd.status).toBe('stale');
  });

  it('gives a reason, never a zero, for what is missing', () => {
    const [chain] = networkStatus(
      [
        {
          ...base,
          price: null,
          price_state: 'unavailable',
          price_reason: 'no route',
          price_at: null,
          gas: null,
          gas_at: null,
        },
      ],
      [{ caip2: base.caip2, id: 'x', name: 'X', latency_ms: null, at: '1000' }],
      1000,
      120,
    ).chains;
    expect(chain?.native.priceUsd).toEqual({ status: 'unavailable', reason: 'no route' });
    expect(chain?.gasUsd).toEqual({ status: 'unavailable', reason: 'not measured yet' });
    expect(chain?.rpcs[0]?.latencyMs).toEqual({ status: 'unavailable', reason: 'the last check failed' });
  });

  it('reports a disputed price as unavailable, since only one value is held', () => {
    const [chain] = networkStatus([{ ...base, price_state: 'disputed' }], [], 1000, 120).chains;
    expect(chain?.native.priceUsd).toEqual({ status: 'unavailable', reason: 'sources disagree' });
  });

  it('leaves out a chain whose native coin has no symbol and keeps at most eight providers', () => {
    const rpcs = Array.from({ length: 10 }, (_, i) => ({
      caip2: base.caip2,
      id: `p${i}`,
      name: 'P',
      latency_ms: i,
      at: '1000',
    }));
    const status = networkStatus([{ ...base, symbol: null }, { ...base, caip2: 'eip155:1' }, base], rpcs, 1000, 120);
    expect(status.chains.map(({ chain }) => chain)).toEqual(['eip155:1', 'eip155:8453']);
    expect(status.chains[1]?.rpcs).toHaveLength(8);
  });
});
