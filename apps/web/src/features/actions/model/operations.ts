// The operations this tab sent, and what to say and do as each one goes (owner, 2026-10-15: every action shows its
// progress where it was pressed). This is the client's own memory of what it asked for, not the operation's state:
// that is read from the API (`GET /v1/operations/{id}`) and only from there. An operation ends here when the API says
// it is final, or when the account that sent it signs out.
import type { Operation, OperationKind } from '@/internal/schemas/private';

export type Tracked = {
  /** The API's id once it took the operation; until then the idempotency key, while the request is on its way. */
  id: string;
  /** Whether the API took it: only then is its status read. */
  accepted: boolean;
  /** The `Idempotency-Key` it was sent with, which also names its toast. */
  key: string;
  kind: OperationKind;
  /** What it acts on, each as `type:id`. */
  subjects: readonly string[];
  /** The account that sent it: another account's operations are never shown. */
  account: string;
  /** The words while it goes (`Claiming fees`), once it went through (`Claimed $12.40`). */
  progress: string;
  done: string;
  /** What changes on screen once it went through, when something does. */
  onConfirmed?: () => void;
  /** Set once the toast and the callback for its outcome ran, so they run once whatever is read after. */
  told: boolean;
  /** A linked wallet already broadcast this hash; retry only its API submission, never signing it again. */
  submission?: { index: number; txHash: string };
};

/** The most operations watched at once; the oldest that is told is let go first. */
const MOST = 50;

const tracked = new Map<string, Tracked>();
const listeners = new Set<() => void>();
let snapshot: readonly Tracked[] = [];
const changed = () => {
  snapshot = [...tracked.values()];
  for (const listener of listeners) listener();
};

export const operations = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  list: () => snapshot,
  pending: (id: string, index: number, txHash: string) => {
    const item = tracked.get(id);
    if (!item) return;
    tracked.set(id, { ...item, submission: { index, txHash } });
    changed();
  },
  submitted: (id: string, index: number) => {
    const item = tracked.get(id);
    if (item?.submission?.index !== index) return;
    const { submission: _submission, ...rest } = item;
    tracked.set(id, rest);
    changed();
  },
  add: (entry: Omit<Tracked, 'told'>) => {
    tracked.set(entry.id, { ...entry, told: false });
    if (tracked.size > MOST)
      for (const [id, item] of tracked)
        if (item.told) {
          tracked.delete(id);
          break;
        }
    changed();
  },
  /** The API took the operation sent under `key`: it is known by the API's id from now on. */
  accepted: (key: string, id: string) => {
    const item = tracked.get(key);
    if (!item) return;
    tracked.delete(key);
    tracked.set(id, { ...item, id, accepted: true });
    changed();
  },
  /** The request did not reach the API, or was refused: there is nothing to watch. */
  remove: (id: string) => {
    if (tracked.delete(id)) changed();
  },
  /** Marks an operation as told; it stays, so a button or a dialog can still read its last state. */
  told: (id: string) => {
    const item = tracked.get(id);
    if (!item || item.told) return;
    tracked.set(id, { ...item, told: true });
    changed();
  },
  /** Forgets every operation of other accounts than `account`, or all of them when `account` is null (sign-out). */
  keepOnly: (account: string | null) => {
    let removed = false;
    for (const [id, item] of tracked)
      if (item.account !== account) {
        tracked.delete(id);
        removed = true;
      }
    if (removed) changed();
  },
};

/** How a status reads on a button or in a dialog, in the words of DESIGN.md 7 (Action status). */
export const phaseOf = (status: Operation['status'] | undefined) => {
  switch (status) {
    case undefined:
    case 'review':
    case 'submitted':
      return 'Sending';
    case 'pending':
      return 'Confirming';
    case 'confirmed':
    case 'finalized':
      return 'Confirmed';
    case 'dropped':
      return 'Dropped';
    case 'expired':
    case 'abandoned':
      return 'Not sent';
    case 'failed':
      return 'Failed';
  }
};

/**
 * Whether the user's part is over: it went through, or it will not. Watching goes on until the status is final. A
 * review that expired or was abandoned was never signed: nothing was sent.
 */
export const settled = (status: Operation['status'] | undefined) =>
  status === 'confirmed' ||
  status === 'finalized' ||
  status === 'failed' ||
  status === 'dropped' ||
  status === 'expired' ||
  status === 'abandoned';

/** An action stays busy until every accepted operation settles; success requires all of them to succeed. */
export const batchPhaseOf = (statuses: readonly (Operation['status'] | undefined)[], failedToStart = false) => {
  const phases = [...statuses.map(phaseOf), ...(failedToStart ? ['Failed'] : [])];
  for (const phase of ['Sending', 'Confirming', 'Failed', 'Dropped', 'Not sent'] as const)
    if (phases.includes(phase)) return phase;
  return 'Confirmed';
};
