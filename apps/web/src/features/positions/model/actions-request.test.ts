import { operationRequestSchema, positionListSchema } from '@invictus/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '@/lib/preference-values';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { ADD_NEEDS_QUOTE, addSpec, claimSpec, closeSpec, rebalanceSpec } from './actions';

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const { positions } = positionListSchema.parse(runtime.request('/v1/me/positions').body);
const [first, second] = positions;
if (!first || !second) throw new Error('the mock has fewer than two positions');
const settings = { ...DEFAULT_PREFERENCES, priority: 'turbo' as const, exitAsset: 'native' as const };
const done = () => {};
/** Every request a spec sends, each checked against the contract. */
const sent = (made: unknown) =>
  (Array.isArray(made) ? made : [made]).map((request) => operationRequestSchema.parse(request));

describe('what each position action sends', () => {
  it('claims the fees of the positions chosen, paid in the asset chosen, at the speed set', () => {
    const [request] = sent(claimSpec([first, second], settings, done).operation({ receive: 'stable' }));
    expect(request).toEqual({
      kind: 'claim-fees',
      target: { positionIds: [first.id, second.id] },
      exitAsset: 'stable',
      speed: 'turbo',
    });
  });

  it('withdraws part of one position, and closes all of it or several', () => {
    const [part] = sent(closeSpec([first], settings, done).operation({ percent: '25', receive: 'auto' }));
    expect(part).toMatchObject({ kind: 'remove', positionId: first.id, percent: '25', exitAsset: 'auto' });
    const [all] = sent(closeSpec([first, second], settings, done).operation({ receive: 'native' }));
    expect(all).toMatchObject({ kind: 'close', positionIds: [first.id, second.id], exitAsset: 'native' });
  });

  it('rebalances each position on its own, by a range around the price the server builds at', () => {
    const requests = sent(rebalanceSpec([first, second], settings, done).operation({ width: '15' }));
    expect(requests.map((request) => request.kind === 'rebalance' && request.positionId)).toEqual([
      first.id,
      second.id,
    ]);
    expect(requests[0]).toMatchObject({ range: { lowPercent: '-15', highPercent: '15' } });
    const [mine] = sent(rebalanceSpec([first], settings, done).operation({ width: 'settings' }));
    expect(mine).toMatchObject({
      range: { lowPercent: settings.zapRangeLow, highPercent: settings.zapRangeHigh },
    });
  });

  it('sends no add until it is quoted, and says why', () => {
    const spec = addSpec(first, settings, done);
    expect(spec.blocked?.({ amount: '100' })).toBe(ADD_NEEDS_QUOTE);
    expect(spec.operation({ amount: '100' })).toEqual([]);
  });
});
