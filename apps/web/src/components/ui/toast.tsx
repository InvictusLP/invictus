'use client';

import {
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  ClipboardX,
  FilterX,
  History,
  Info,
  LoaderCircle,
  type LucideIcon,
  RotateCcw,
  TriangleAlert,
  UserCheck,
  UserX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';

type Kind = 'success' | 'error' | 'warning' | 'info' | 'pending';

/** One step of an action sent as several transactions, as its toast shows it (owner, 2026-10-22). */
export type ToastStep = { label: string; status: 'waiting' | 'pending' | 'done' | 'failed' };

type Notice = {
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

const KIND_ICON: Record<Kind, LucideIcon> = {
  success: CircleCheck,
  error: CircleAlert,
  warning: TriangleAlert,
  info: Info,
  pending: LoaderCircle,
};
const STEP_ICON = { waiting: Circle, pending: LoaderCircle, done: Check, failed: X } as const;
const STEP_TONE = { waiting: 'text-fg-faint', pending: 'text-white', done: 'text-pos', failed: 'text-neg' } as const;

/** The steps in a row, each its icon and word: done in green, the one going turning, a failed one red. */
function Steps({ steps }: { steps: readonly ToastStep[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-meta">
      {steps.map((step, index) => {
        const Icon = STEP_ICON[step.status];
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the steps of one action are fixed in their order
          <li key={index} className={cn('flex items-center gap-1', STEP_TONE[step.status])}>
            <Icon aria-hidden className={cn('size-3', step.status === 'pending' && 'animate-spin')} />
            <span>{step.label}</span>
            <span className="sr-only">, {step.status}</span>
          </li>
        );
      })}
    </ol>
  );
}

const KIND_TONE: Record<Kind, string> = {
  success: 'text-pos',
  error: 'text-neg',
  warning: 'text-caution',
  info: 'text-fg-soft',
  pending: 'text-fg-soft',
};

/**
 * One toast (DESIGN.md 7, Toasts). It floats over the whole app, so it has the one soft shadow of the design: without
 * it a toast over the top bar reads as part of the bar. From the left: the icon of the case in the colour of its
 * kind, then what happened in white and, under it when naming it helps, the thing it happened to; at the right one
 * step when there is one, and a cross. It is at least 56px high, the height a line of text, a 32px button and their
 * padding need, and it grows by a line when it has a detail. Text is cut short before it wraps.
 */
function ToastCard({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const Icon = notice.icon ?? KIND_ICON[notice.kind];
  return (
    // The mark the stylesheet finds the card by, inside the wrapper the library puts around it.
    <div
      data-toast-card
      className="flex min-h-14 w-full items-center gap-3 rounded-panel bg-raised py-2.5 pr-2.5 pl-4 text-body text-fg shadow-float inset-ring inset-ring-edge"
    >
      <Icon
        aria-hidden
        className={cn('size-4.5 shrink-0', KIND_TONE[notice.kind], notice.kind === 'pending' && 'animate-spin')}
      />
      {notice.onOpen ? (
        // The words lead to what the notice is about; the cross still only dismisses it.
        <button
          type="button"
          onClick={() => {
            notice.onOpen?.();
            onDismiss();
          }}
          className="flex min-w-0 flex-1 flex-col gap-0.5 text-left"
        >
          <span className="truncate font-medium text-white">{notice.title}</span>
          {notice.steps ? <Steps steps={notice.steps} /> : null}
          {notice.detail ? <span className="truncate text-fg-soft text-meta">{notice.detail}</span> : null}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium text-white">{notice.title}</span>
          {notice.steps ? <Steps steps={notice.steps} /> : null}
          {notice.detail ? <span className="truncate text-fg-soft text-meta">{notice.detail}</span> : null}
        </div>
      )}
      {notice.action ? (
        <button
          type="button"
          onClick={() => {
            notice.action?.onClick();
            onDismiss();
          }}
          className="h-8 shrink-0 rounded-full bg-fill-4 px-3 font-semibold text-meta text-white transition-colors duration-200 ease-ui hover:bg-light hover:text-ink"
        >
          {notice.action.label}
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onDismiss}
        className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-fg-dim transition-colors duration-200 ease-ui hover:bg-fill-4 hover:text-white"
      >
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/** Shows a notice at the top of the page, in the middle. */
const notify = (notice: Notice) =>
  toast.custom((id) => <ToastCard notice={notice} onDismiss={() => toast.dismiss(id)} />, {
    ...(notice.id ? { id: notice.id } : {}),
    duration: notice.duration ?? (notice.kind === 'pending' ? Number.POSITIVE_INFINITY : notice.action ? 6000 : 3200),
  });

/**
 * Every notice the app shows, in one place, so each case has one wording and one icon wherever it is raised. A notice
 * says what happened, never what will: a step that only starts something has no toast, and neither has a change the
 * user is looking at.
 */

export const notices = {
  /**
   * Something went to the clipboard. The toast says that and no more (owner, 2026-10-13): which address it was is on
   * the control that was pressed, and repeating it here only makes the line longer.
   */
  copied: (what: 'Address' | 'Pool ID' | 'Image' | 'Link' = 'Address') =>
    notify({ kind: 'success', icon: ClipboardCheck, title: `${what} copied to your clipboard` }),
  /**
   * An action on its way, in a verb ending in -ing (`Claiming fees`, `Rebalancing SOL / USDC`), until it
   * is replaced by its confirmation under the same `id` (owner, 2026-10-14).
   */
  actionPending: (title: string, id: string) => notify({ kind: 'pending', title, id }),
  /**
   * An action of several transactions on its way (owner, 2026-10-22: EVM has no atomic zap yet): its pending notice,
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
   * then names the file with a step to save it (owner, 2026-10-15).
   */
  fileMaking: (title: string, id: string) => notify({ kind: 'pending', title, id }),
  /**
   * A file made in the browser and saved by itself (owner, 2026-10-24: no button to press for it). Clicking the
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
  dismiss: (id: string) => toast.dismiss(id),
  /** For the design kit and for cases that have no wording of their own yet. */
  show: notify,
};
