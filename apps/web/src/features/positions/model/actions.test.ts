import { positionListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config';
import { createMockRuntime } from '../../../../mocks/runtime';
import { rebalanceSpec, sendsAtOnce } from './actions';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const position = positions.find((position) => position.rangeLow !== null);
if (!position) throw new Error('The mock has no ranged position');
const exact = (value: string) => ({ status: 'exact', value, observedAt: BUILD_EPOCH }) as const;
const missing = { status: 'unavailable', reason: 'Not read yet.' } as const;
const ready = { ...position, price: exact('2'), valueUsd: exact('100') };
const settings = { ...DEFAULT_PREFERENCES, maxGasUsd: 'off' } as const;
const done = () => {};

describe('rebalance confirmation', () => {
  it.each([missing, { status: 'stale', value: '100', observedAt: BUILD_EPOCH } as const, exact('0'), exact('-1')])(
    'blocks a $status valuation without changing the preview',
    (valueUsd) => {
      const unvalued = { ...ready, valueUsd };
      for (const batch of [[unvalued], [ready, unvalued]]) {
        const spec = rebalanceSpec(batch, settings, done);
        for (const values of [{}, { width: 'settings' }, { width: '5' }, { width: '15' }, { width: '30' }]) {
          expect(spec.blocked?.(values)).toContain('not valued');
          expect(spec.rows(values)).toContainEqual({
            label: batch.length === 1 ? 'Swap' : 'Swaps',
            value: 'Not valued',
          });
        }
        expect(sendsAtOnce(spec, false)).toBe(false);
      }
    },
  );

  it('preserves the unknown-price guard and preview', () => {
    const spec = rebalanceSpec([{ ...ready, price: missing }], settings, done);
    expect(spec.blocked?.({})).toBe('The price of a position is not known, so its new range cannot be set.');
    expect(spec.rows({})).toContainEqual({ label: 'Price', value: 'Not known' });
  });

  it('allows known estimates for one or several positions', () => {
    for (const batch of [[ready], [ready, { ...ready, id: `${ready.id}-other` }]]) {
      const spec = rebalanceSpec(batch, settings, done);
      expect(spec.blocked?.({})).toBeNull();
      expect(sendsAtOnce(spec, false)).toBe(true);
      expect(spec.rows({}).some((row) => row.value === 'Not valued')).toBe(false);
    }
  });

  it('preserves the sending fee limit after the estimate is known', () => {
    const expensive = { ...ready, pool: { ...ready.pool, identity: { ...ready.pool.identity, chain: 'eip155:1' } } };
    const spec = rebalanceSpec([expensive], { ...settings, maxGasUsd: '1' }, done);
    expect(spec.blocked?.({})).toContain('above your fee limit');
    expect(sendsAtOnce(spec, false)).toBe(false);
  });
});
