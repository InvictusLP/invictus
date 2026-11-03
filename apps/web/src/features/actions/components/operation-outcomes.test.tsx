import type { Operation } from '@invictus/contracts';
import type { ComponentProps, EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Button } from '@/components/ui/button';
import { notices } from '@/components/ui/toast';
import { inbox } from '@/features/alerts/model/inbox';
import { soundFor } from '@/lib/sounds';
import { operations, type Tracked } from '../model/operations';
import { ActionContent, type ActionSpec } from './action-dialog';
import { OperationWatcher } from './operation-watcher';

const state = vi.hoisted(() => ({
  data: undefined as Pick<Operation, 'status' | 'steps' | 'error'> | undefined,
  effects: [] as EffectCallback[],
  button: null as ComponentProps<typeof Button> | null,
  /** How many null states this render has seen: only the first, the dialog's operation id, is seeded. */
  nulls: 0,
  failedToStart: false,
}));

// Run collected effects after rendering; seed the dialog's accepted operation IDs without a browser DOM.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: (effect: EffectCallback) => state.effects.push(effect),
  useEffectEvent: (callback: unknown) => callback,
  // Only the first null state, the dialog's submission, is seeded; the review state stays empty.
  useState: (initial: unknown) => [
    initial === null && state.nulls++ === 0 ? { ids: ['op-outcome'], failedToStart: state.failedToStart } : initial,
    vi.fn(),
  ],
}));
vi.mock('../hooks/use-operations', () => ({
  useOperation: () => ({ data: state.data }),
  useOperations: (ids: readonly string[]) => ids.map(() => ({ data: state.data })),
  useTracked: () => operations.list(),
  usePrepareOperation: () => vi.fn(),
  useConfirmOperation: () => vi.fn(),
  abandonOperation: vi.fn(),
}));
vi.mock('@/providers/auth', () => ({ useAuth: () => ({ status: 'signed-in', account: { id: 'account-1' } }) }));
vi.mock('@/components/ui/toast', () => ({
  notices: { actionSteps: vi.fn(), actionConfirmed: vi.fn(), actionFailed: vi.fn() },
}));
vi.mock('@/features/alerts/model/inbox', () => ({ inbox: { raise: vi.fn() } }));
vi.mock('@/lib/sounds', async (original) => ({
  ...(await original<typeof import('@/lib/sounds')>()),
  soundFor: vi.fn(),
}));
vi.mock('@/components/ui/button', () => ({
  Button: (props: ComponentProps<typeof Button>) => {
    state.button = props;
    return <button type="button">{props.children}</button>;
  },
}));

const item = {
  id: 'op-outcome',
  accepted: true,
  key: 'op-outcome-key',
  kind: 'swap',
  subjects: ['position:position-1'],
  account: 'account-1',
  progress: 'Swapping',
  done: 'Swapped',
  onConfirmed: vi.fn(),
} satisfies Omit<Tracked, 'told'>;
const watch = () => {
  renderToStaticMarkup(<OperationWatcher />);
  for (const effect of state.effects.splice(0)) effect();
};

beforeEach(() => {
  vi.clearAllMocks();
  state.data = undefined;
  state.effects = [];
  state.button = null;
  state.failedToStart = false;
  state.nulls = 0;
  operations.keepOnly(null);
  operations.add(item);
});

describe('operation outcomes', () => {
  it.each(['failed', 'dropped', 'expired', 'abandoned'] as const)('reports %s as a failure once', (status) => {
    state.data = { status, steps: [], error: { code: status, message: 'The operation did not go through' } };
    watch();
    watch();
    expect(notices.actionFailed).toHaveBeenCalledExactlyOnceWith(
      status === 'dropped' ? 'Swapping was dropped' : 'Swapping failed',
      state.data.error?.message,
      item.key,
      undefined,
    );
    expect(soundFor).toHaveBeenCalledExactlyOnceWith('trade-failed');
    expect(inbox.raise).toHaveBeenCalledOnce();
    expect(notices.actionConfirmed).not.toHaveBeenCalled();
    expect(item.onConfirmed).not.toHaveBeenCalled();
    expect(operations.list()[0]?.told).toBe(true);
  });

  it.each(['confirmed', 'finalized'] as const)('keeps %s as a success once', (status) => {
    state.data = { status, steps: [], error: null };
    watch();
    watch();
    expect(notices.actionConfirmed).toHaveBeenCalledExactlyOnceWith(item.done, item.key);
    expect(soundFor).toHaveBeenCalledExactlyOnceWith('trade-success');
    expect(inbox.raise).toHaveBeenCalledExactlyOnceWith('transaction', item.done);
    expect(item.onConfirmed).toHaveBeenCalledOnce();
    expect(notices.actionFailed).not.toHaveBeenCalled();
  });

  it('keeps watching an unsettled operation', () => {
    state.data = { status: 'pending', steps: [], error: null };
    watch();
    expect(notices.actionFailed).not.toHaveBeenCalled();
    expect(notices.actionConfirmed).not.toHaveBeenCalled();
    expect(item.onConfirmed).not.toHaveBeenCalled();
    expect(operations.list()[0]?.told).toBe(false);
  });
});

describe('the action dialog', () => {
  const spec: ActionSpec = {
    title: 'Swap',
    fields: () => [],
    rows: () => [],
    commit: () => 'Swap',
    progress: () => item.progress,
    done: () => item.done,
    operation: () => ({ kind: 'cancel-order', operationId: 'op-12345678' }),
  };

  it.each(['expired', 'abandoned'] as const)('shows %s as Not sent with a failure and Close action', (status) => {
    state.data = { status, steps: [], error: null };
    const onClose = vi.fn();
    state.nulls = 0;
    const html = renderToStaticMarkup(<ActionContent spec={spec} onClose={onClose} />);
    expect(html).toContain('Not sent');
    expect(html).toContain('bg-neg/10');
    expect(html).toContain('role="alert"');
    expect(state.button?.children).toBe('Close');
    state.button?.onClick?.({} as never);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each(['pending', 'confirmed', 'finalized'] as const)(
    'tracks an accepted operation that is %s after another request failed to start',
    (status) => {
      state.failedToStart = true;
      state.data = { status, steps: [], error: null };
      const html = renderToStaticMarkup(<ActionContent spec={spec} onClose={vi.fn()} />);
      expect(html).not.toContain('>Final<');
      expect(html).not.toContain('>Done<');
      if (status === 'pending') {
        expect(html).toContain('Confirming');
        expect(state.button?.disabled).toBe(true);
      } else {
        expect(html).toContain('Failed');
        expect(html).toContain('Part of this action did not start. Other operations may have completed.');
        expect(html).not.toContain('Nothing changed');
        expect(state.button?.children).toBe('Close');
      }
    },
  );
});
