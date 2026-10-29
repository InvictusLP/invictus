import type { OperationRequest } from '@invictus/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '@/components/ui/toast';
import type { Operation } from '@/internal/schemas/private';
import { batchPhaseOf } from '../model/operations';
import { type ActionSpec, useSendSpec } from './action-dialog';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), confirm: vi.fn(), abandon: vi.fn() }));
// The hooks are called outside a render here: a callback is itself.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('../hooks/use-operations', () => ({
  usePrepareOperation: () => mocks.prepare,
  useConfirmOperation: () => mocks.confirm,
  abandonOperation: mocks.abandon,
}));
vi.mock('@/providers/preferences', () => ({ usePreferences: () => ({ maxGasUsd: 'off' }) }));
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

/** An operation under review, as the API answers a prepare; `acknowledge` adds what the user must tick. */
const reviewed = (id: string, acknowledge = false) =>
  ({
    id,
    review: {
      blocks: [],
      walletBusy: null,
      stepUpRequired: false,
      mfaRequired: false,
      acknowledgements: acknowledge ? [{ id: 'order-rests', text: 'The order rests.' }] : [],
    },
  }) as unknown as Operation;

describe('action submission at once', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    vi.mocked(notices.actionFailed).mockClear();
  });

  it('reports the blocked reason without building or preparing requests', async () => {
    const operation = vi.fn();
    expect(await useSendSpec()({ ...spec, operation, blocked: () => 'Fee limit exceeded' })).toBeNull();
    expect(operation).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(notices.actionFailed).toHaveBeenCalledWith('Rebalancing did not start', 'Fee limit exceeded');
  });

  it('closes the prepared reviews and signs nothing when one request is not prepared', async () => {
    mocks.prepare.mockResolvedValueOnce(reviewed('op-0')).mockRejectedValueOnce(new Error('down'));
    expect(await useSendSpec()(spec)).toBeNull();
    expect(mocks.prepare).toHaveBeenCalledTimes(2);
    expect(mocks.abandon).toHaveBeenCalledWith('op-0');
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('signs nothing and closes every review when one asks the user to acknowledge', async () => {
    mocks.prepare
      .mockResolvedValueOnce(reviewed('op-0'))
      .mockResolvedValueOnce(reviewed('op-1', true))
      .mockResolvedValueOnce(reviewed('op-2'));
    expect(await useSendSpec()(spec)).toBeNull();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.abandon.mock.calls.map(([id]) => id)).toEqual(['op-0', 'op-1', 'op-2']);
  });

  it('confirms each request in order when no review asks anything, and answers the first id', async () => {
    for (const id of ['op-0', 'op-1', 'op-2']) mocks.prepare.mockResolvedValueOnce(reviewed(id));
    mocks.confirm.mockImplementation(async (operation: Operation) => operation.id);
    expect(await useSendSpec()(spec)).toBe('op-0');
    expect(mocks.prepare.mock.calls.map(([request]) => request)).toEqual(requests);
    expect(mocks.confirm.mock.calls.map(([operation, ticks]) => [operation.id, ticks])).toEqual([
      ['op-0', []],
      ['op-1', []],
      ['op-2', []],
    ]);
  });

  it('stops at the first confirmation that does not start, and closes the reviews after it', async () => {
    for (const id of ['op-0', 'op-1', 'op-2']) mocks.prepare.mockResolvedValueOnce(reviewed(id));
    mocks.confirm.mockResolvedValueOnce('op-0').mockResolvedValueOnce(null);
    expect(await useSendSpec()(spec)).toBe('op-0');
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.abandon.mock.calls.map(([id]) => id)).toEqual(['op-2']);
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
