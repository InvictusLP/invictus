// The steps of an operation sent as several transactions, in the words a toast and a history show them.
import type { Operation, OperationStep } from '@/internal/schemas/private';

/** Each step as a toast or a history names it. */
export const STEP_LABEL: Record<OperationStep, string> = {
  approve: 'Approve',
  wrap: 'Wrap',
  swap: 'Swap',
  mint: 'Deposit',
  withdraw: 'Withdraw',
  collect: 'Collect',
  order: 'Place order',
  fee: 'Fee',
  transfer: 'Transfer',
  revoke: 'Revoke',
};

/** Each step as a sentence names it: "failed at the approval". */
export const STEP_NOUN: Record<OperationStep, string> = {
  approve: 'approval',
  wrap: 'wrap',
  swap: 'swap',
  mint: 'deposit',
  withdraw: 'withdrawal',
  collect: 'collection',
  order: 'order',
  fee: 'fee step',
  transfer: 'transfer',
  revoke: 'revocation',
};

/** A step's status as a mark shows it: one that is signed and not yet included is still going. */
export const markOf = (status: Operation['steps'][number]['status']) => (status === 'signed' ? 'pending' : status);
