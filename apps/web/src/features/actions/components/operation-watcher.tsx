'use client';

import { useEffect, useEffectEvent } from 'react';
import { notices, type ToastStep } from '@/components/ui/toast';
import { inbox } from '@/features/alerts';
import { isFinal, type Operation, type OperationStep } from '@/internal/schemas/private';
import { soundFor } from '@/lib/sounds';
import { useAuth } from '@/providers/auth';
import { useOperation, useTracked } from '../hooks/use-operations';
import { operations, settled, type Tracked } from '../model/operations';

/** Each step of an operation of several transactions, in the words of its toast. */
const STEP_LABEL: Record<OperationStep, string> = {
  approve: 'Approve',
  wrap: 'Wrap',
  swap: 'Swap',
  mint: 'Deposit',
  withdraw: 'Withdraw',
  collect: 'Collect',
  order: 'Place order',
  fee: 'Fee',
};
const STEP_NOUN: Record<OperationStep, string> = {
  approve: 'approval',
  wrap: 'wrap',
  swap: 'swap',
  mint: 'deposit',
  withdraw: 'withdrawal',
  collect: 'collection',
  order: 'order',
  fee: 'fee step',
};

const stepsOf = (operation: Operation): ToastStep[] =>
  operation.steps.map((row) => ({ label: STEP_LABEL[row.step], status: row.status }));

/** One operation in flight: read until final, and told once when the user's part is over. */
function Watch({ item }: { item: Tracked }) {
  // Read until final (`useOperation` stops by itself then), so a status shown in a dialog is the last one.
  const { data } = useOperation(item.id);
  // While an operation of several transactions goes, its toast shows each step as it moves (owner, 2026-10-22).
  const trail = data && data.steps.length > 0 ? data.steps.map((row) => row.status).join() : null;
  // The toast changes only when a step does (`trail`).
  const showSteps = useEffectEvent(() => {
    if (!data || item.told || settled(data.status)) return;
    notices.actionSteps(item.progress, stepsOf(data), item.key);
  });
  useEffect(() => {
    if (trail !== null) showSteps();
  }, [trail]);
  useEffect(() => {
    if (!data || item.told || !settled(data.status) || (item.kind === 'zap' && !isFinal(data.status))) return;
    operations.told(item.id);
    if (data.status === 'failed' || data.status === 'dropped') {
      // A failure of one step names it: the steps before it went through, and stay done.
      const at = data.steps.find((row) => row.status === 'failed');
      const where = at ? ` at the ${STEP_NOUN[at.step]}` : '';
      const title =
        data.status === 'dropped' ? `${item.progress} was dropped${where}` : `${item.progress} failed${where}`;
      notices.actionFailed(
        title,
        data.error?.message ?? 'Nothing changed',
        item.key,
        data.steps.length > 0 ? stepsOf(data) : undefined,
      );
      inbox.raise('transaction', title);
      soundFor('trade-failed');
      return;
    }
    notices.actionConfirmed(item.done, item.key);
    soundFor('trade-success');
    inbox.raise('transaction', item.done);
    item.onConfirmed?.();
  }, [data, item]);
  return null;
}

/**
 * Watches every operation this tab sent until the API says it is final, toasts how each ended, and forgets the
 * operations of an account that signed out, so one account never sees another's. Mounted once, in the terminal's
 * layout; it draws nothing.
 */
export function OperationWatcher() {
  const auth = useAuth();
  const account = auth.status === 'signed-in' ? auth.account.id : null;
  useEffect(() => operations.keepOnly(account), [account]);
  const tracked = useTracked();
  return (
    <>
      {tracked
        .filter((item) => item.accepted)
        .map((item) => (
          <Watch key={item.id} item={item} />
        ))}
    </>
  );
}
