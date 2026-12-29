import type { LucideIcon } from 'lucide-react';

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
