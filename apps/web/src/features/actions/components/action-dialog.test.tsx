import type { OperationRequest } from '@invictus/contracts';
import { describe, expect, it, vi } from 'vitest';
import { notices } from '@/components/ui/toast';
import { batchPhaseOf } from '../model/operations';
import { type ActionSpec, useSendSpec } from './action-dialog';

const send = vi.hoisted(() => vi.fn());
vi.mock('../hooks/use-operations', () => ({ useSendOperation: () => send }));
vi.mock('@/components/ui/toast', () => ({ notices: { actionFailed: vi.fn() } }));
const requests: OperationRequest[] = ['one', 'two', 'three'].map((positionId) => ({
  kind: 'rebalance',
  positionId,
  range: { lowPercent: '-5', highPercent: '5' },
  strategy: 'spot',
  slippage: 'auto',
  speed: 'standard',
}));
const spec: ActionSpec = {
  title: 'Rebalance',
  fields: () => [],
  rows: () => [],
  commit: () => 'Rebalance',
  progress: () => 'Rebalancing',
  done: () => 'Rebalanced',
  operation: () => requests,
};

describe('action submission', () => {
  it('reports the blocked reason without building or sending requests', async () => {
    send.mockReset();
    const operation = vi.fn();
    expect(await useSendSpec()({ ...spec, operation, blocked: () => 'Fee limit exceeded' })).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(notices.actionFailed).toHaveBeenCalledWith('Rebalancing did not start', 'Fee limit exceeded');
  });

  it.each([0, 1, 2, 3])('keeps every accepted ID and stops after %i accepted operations', async (accepted) => {
    send.mockReset().mockResolvedValue(null);
    for (let index = 0; index < accepted; index++) send.mockResolvedValueOnce(`op-${index}`);
    const result = await useSendSpec({ batch: true })(spec);
    expect(send).toHaveBeenCalledTimes(Math.min(accepted + 1, requests.length));
    expect(send.mock.calls.map(([input]) => input.request)).toEqual(requests.slice(0, accepted + 1));
    expect(result).toEqual(
      accepted
        ? {
            first: 'op-0',
            ids: Array.from({ length: accepted }, (_, i) => `op-${i}`),
            failedToStart: accepted < requests.length,
          }
        : null,
    );
  });

  it('returns the same first ID for a single request', async () => {
    send.mockReset().mockResolvedValue('op-single');
    expect(await useSendSpec()({ ...spec, operation: () => requests[0] as OperationRequest })).toBe('op-single');
  });
});

describe('batch progress', () => {
  it('waits for later operations and missing status reads', () => {
    expect(batchPhaseOf(['confirmed', 'pending'])).toBe('Confirming');
    expect(batchPhaseOf(['confirmed', undefined])).toBe('Sending');
    expect(batchPhaseOf(['failed', 'pending'])).toBe('Confirming');
  });

  it('requires all operations to succeed and retains a later failure', () => {
    expect(batchPhaseOf(['confirmed', 'failed'])).toBe('Failed');
    expect(batchPhaseOf(['finalized', 'dropped'])).toBe('Dropped');
    expect(batchPhaseOf(['confirmed', 'expired'])).toBe('Not sent');
    expect(batchPhaseOf(['finalized', 'confirmed'])).toBe('Confirmed');
    expect(batchPhaseOf(['finalized', 'finalized'])).toBe('Confirmed');
  });

  it('keeps accepted operations busy but never succeeds after a later start failure', () => {
    expect(batchPhaseOf(['pending'], true)).toBe('Confirming');
    expect(batchPhaseOf([undefined], true)).toBe('Sending');
    expect(batchPhaseOf(['confirmed'], true)).toBe('Failed');
    expect(batchPhaseOf(['finalized', 'finalized'], true)).toBe('Failed');
  });
});
