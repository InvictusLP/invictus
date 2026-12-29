'use client';

import {
  CircleCheck,
  ClipboardCheck,
  ClipboardX,
  FilterX,
  History,
  type LucideIcon,
  RotateCcw,
  UserCheck,
  UserX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { lazy, Suspense, useSyncExternalStore } from 'react';

type Kind = 'success' | 'error' | 'warning' | 'info' | 'pending';

/** One step of an action sent as several transactions, as its toast shows it. */
export type ToastStep = { label: string; status: 'waiting' | 'pending' | 'done' | 'failed' };

export type Notice = {
  kind: Kind;
  /** What happened, in a few words: "Pool address copied to your clipboard". */
  title: string;
  /** A second line under the title: the thing it happened to, or what it means. */
  detail?: string;
  /** The steps of an action of several transactions, each with its state, under the title. */
  steps?: readonly ToastStep[];
  /** The icon of the case. Left out, it is the icon of the kind. */
  icon?: LucideIcon;
  /** Where the notice leads when it is clicked: the page of the thing it is about. */
  onOpen?: () => void;
  /** One step that follows from the notice: "Undo", "View". */
  action?: { label: string; onClick: () => void };
  /**
   * A name for a notice that reports one state: a second notice of the same name replaces the first instead of
   * stacking under it, as "Back online" replaces "Connection lost". So does a notice whose step undoes a change,
   * since only the last change can be undone. A copy has no name, so three copies are three toasts in the stack.
   */
  id?: string;
  /** How long it stays, in milliseconds. A notice of something still going on stays until it is replaced. */
  duration?: number;
};

// Load Sonner on the first notification. Deliver queued updates in order only after the host has subscribed.
type Deliver = (event: Notice | string) => void;
let deliver: Deliver | undefined;
const pending: (Notice | string)[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const send = (event: Notice | string) => {
  if (deliver) return deliver(event);
  if (pending.length === 32) pending.shift();
  pending.push(event);
  for (const listener of listeners) listener();
};
const notify = (notice: Notice) => send(notice);
const connect = (show: Deliver) => {
  deliver = show;
  for (const event of pending.splice(0)) show(event);
  return () => {
    deliver = undefined;
  };
};
const Host = lazy(() => import('./toaster').then((m) => ({ default: m.Toaster })));
export function ToastHost() {
  const needed = useSyncExternalStore(
    subscribe,
    () => !!deliver || pending.length > 0,
    () => false,
  );
  return needed ? (
    <Suspense fallback={null}>
      <Host connect={connect} />
    </Suspense>
  ) : null;
}

/**
 * Every notice the app shows, in one place, so each case has one wording and one icon wherever it is raised. A notice
 * says what happened, never what will: a step that only starts something has no toast, and neither has a change the
 * user is looking at.
 */

export const notices = {
  /**
   * Something went to the clipboard. The toast says that and no more: which address it was is on
   * the control that was pressed, and repeating it here only makes the line longer.
   */
  copied: (what: 'Address' | 'Pool ID' | 'Image' | 'Link' = 'Address') =>
    notify({ kind: 'success', icon: ClipboardCheck, title: `${what} copied to your clipboard` }),
  /**
   * An action on its way, in a verb ending in -ing (`Claiming fees`, `Rebalancing SOL / USDC`), until it
   * is replaced by its confirmation under the same `id`.
   */
  actionPending: (title: string, id: string) => notify({ kind: 'pending', title, id }),
  /**
   * An action of several transactions on its way (EVM has no atomic zap yet): its pending notice,
   * replaced under the same `id` as each step goes, so the user sees which step it is on.
   */
  actionSteps: (title: string, steps: readonly ToastStep[], id: string) =>
    notify({ kind: 'pending', title, steps, id }),
  /** An action the user confirmed went through: what it did, in a few words (`Sent 1.2 ETH`). With the `id` of its
   * pending notice, it takes that notice's place. */
  actionConfirmed: (title: string, id?: string, detail?: string) =>
    notify({
      kind: 'success',
      icon: CircleCheck,
      title,
      ...(id ? { id } : {}),
      ...(detail ? { detail } : {}),
    }),
  /**
   * An action that did not go through, or did not start: what, and why in words. It takes its pending notice's place;
   * with its steps, the one it failed at is marked.
   */
  actionFailed: (title: string, detail: string, id?: string, steps?: readonly ToastStep[]) =>
    notify({ kind: 'error', title, detail, ...(steps ? { steps } : {}), ...(id ? { id } : {}), duration: 8000 }),
  /**
   * A file being made in the browser, such as the video of a share card: it stays until it is ready or failed, and
   * then names the file with a step to save it.
   */
  fileMaking: (title: string, id: string) => notify({ kind: 'pending', title, id }),
  /**
   * A file made in the browser and saved by itself (no button to press for it). Clicking the
   * notice saves it again, for a download the browser lost or blocked.
   */
  fileSaved: (title: string, id: string, saveAgain: () => void) =>
    notify({
      kind: 'success',
      icon: CircleCheck,
      title,
      detail: 'Saved to your downloads · click to save again',
      id,
      onOpen: saveAgain,
      duration: 6000,
    }),
  /** The browser refused the clipboard. */
  /** A change to the account went through, such as a way to sign in removed. */
  accountUpdated: (title: string) => notify({ kind: 'success', icon: UserCheck, title }),
  /** A change to the account did not go through; nothing about the account changed. */
  accountFailed: (title: string) =>
    notify({ kind: 'error', icon: UserX, title, detail: 'Nothing changed. Try again in a moment.' }),
  copyFailed: () =>
    notify({
      kind: 'error',
      icon: ClipboardX,
      title: 'Could not copy to your clipboard',
      detail: 'Blocked by the browser',
    }),
  /** The browser refused to hand over the clipboard, for a paste into a field. */
  pasteFailed: () =>
    notify({
      kind: 'error',
      icon: ClipboardX,
      title: 'Could not read your clipboard',
      detail: 'Allow it in the browser, or paste with Ctrl or Cmd and V',
    }),
  /** Every setting went back to its default. */
  settingsReset: () =>
    notify({
      kind: 'info',
      icon: RotateCcw,
      title: 'Settings reset to defaults',
      id: 'settings',
    }),
  /** The filters of a list were all taken off. */
  filtersCleared: (count: number, undo: () => void) =>
    notify({
      kind: 'info',
      icon: FilterX,
      title: count === 1 ? '1 filter cleared' : `${count} filters cleared`,
      action: { label: 'Undo', onClick: undo },
      id: 'filters',
    }),
  /** The list of the pools viewed last was emptied. */
  recentCleared: () =>
    notify({
      kind: 'info',
      icon: History,
      title: 'Recent pools cleared',
      id: 'recent',
    }),
  /** The API stopped answering. It stays until the connection is back. */
  connectionLost: () =>
    notify({
      kind: 'error',
      icon: WifiOff,
      title: 'Connection lost',
      detail: 'Figures may be out of date',
      id: 'connection',
      duration: Number.POSITIVE_INFINITY,
    }),
  connectionBack: () => notify({ kind: 'success', icon: Wifi, title: 'Back online', id: 'connection' }),
  /**
   * A position's range stopped holding the price (red), or the price came near its edge (amber), raised through the
   * inbox (features/alerts). In a few words; clicking it opens the positions. A position's two notices share a name
   * (`subject`, the position), so a price that crosses back and forth replaces the toast instead of stacking.
   */
  rangeLeft: (title: string, subject: string, open: (() => void) | null) =>
    notify({ kind: 'error', title, ...(open ? { onOpen: open } : {}), id: `range-${subject}` }),
  rangeNearEdge: (title: string, subject: string, open: (() => void) | null) =>
    notify({ kind: 'warning', title, ...(open ? { onOpen: open } : {}), id: `range-${subject}` }),
  /** Takes a notice down by its `id`, as a page does with its opening notice. */
  dismiss: (id: string) => send(id),
  /** For the design kit and for cases that have no wording of their own yet. */
  show: notify,
};
