// The one place every notification of the terminal goes through (DESIGN.md 7, Inbox). A source raises an alert
// (the range of a position, a transaction that went through); the inbox drops it when its alert is off in the
// settings, keeps it in a list the bell of the top bar reads, and shows it as a toast when it is news the user did
// not cause. So the toast, the dropdown and the settings never disagree about what was told.
//
// What this tab raises lives in the list below; the notifications the API kept for the account are read beside it
// (`hooks/use-server-inbox.ts`) and the bell shows both.

import type { ALERT_KINDS, InboxPage } from '@invictus/contracts';

/**
 * What an alert is about: a kind of the API's alert rules, a file the user asked for (such as the video of a share
 * card, always kept so it can be saved again from the list), or information.
 */
export type AlertKind = (typeof ALERT_KINDS)[number] | 'file' | 'info';

/** The kinds the account's settings turn on or off for the whole account; the web raises these itself. */
type SwitchedKind = 'out-of-range' | 'near-edge' | 'fees-ready' | 'transaction';

export type Alert = {
  id: string;
  kind: AlertKind;
  /** What happened, in a few words: "ETH/USDC is out of range". */
  title: string;
  /** What it is about, such as a position's id, so its toasts replace each other; null for a one-off. */
  subject: string | null;
  /** The page it is about, opened when it is clicked; null when it is about nothing to open. */
  href: string | null;
  /** What clicking it does instead of opening a page, such as saving a file again; null for none. */
  run: (() => void) | null;
  /** When it was raised, in milliseconds. */
  at: number;
  read: boolean;
};

/** Which kinds are on, from the settings, and how to open a page. Set by the alert center of the app. */
type InboxRules = {
  on: Record<SwitchedKind, boolean>;
  /** Shows a raised alert as a toast. A transaction has its own toast where it was confirmed, so it has none here. */
  toast: (alert: Alert, open: (() => void) | null) => void;
  navigate: (href: string) => void;
};

/**
 * The most alerts kept: the ten newest, which the panel of the bell shows without scrolling.
 * An older one drops off, and no longer counts as unread.
 */
const MOST_ALERTS = 10;

type Listener = () => void;

/**
 * A page of this app, or null: an alert opens only a path on this origin, never `//host`, `/\host` or a URL, so a
 * link that came from elsewhere cannot lead out of the terminal.
 */
export const internalPath = (href: string | null) => (href !== null && /^\/(?![/\\])/.test(href) ? href : null);

const createInbox = (now: () => number = Date.now) => {
  let alerts: readonly Alert[] = [];
  let rules: InboxRules | null = null;
  let count = 0;
  const listeners = new Set<Listener>();
  const set = (next: readonly Alert[]) => {
    alerts = next;
    for (const listener of listeners) listener();
  };
  const open = (alert: Alert) => {
    set(alerts.map((item) => (item.id === alert.id ? { ...item, read: true } : item)));
    if (alert.href) rules?.navigate(alert.href);
    alert.run?.();
  };
  return {
    configure: (next: InboxRules) => {
      rules = next;
    },
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: () => alerts,
    /**
     * Raises an alert. It is dropped when its kind is off, or before the settings are known; otherwise it leads
     * the list, unread, and is shown as a toast.
     */
    raise: (kind: SwitchedKind, title: string, href: string | null = null, subject: string | null = null) => {
      if (!rules?.on[kind]) return null;
      count += 1;
      const alert: Alert = {
        id: `alert-${count}`,
        kind,
        title,
        subject,
        href: internalPath(href),
        run: null,
        at: now(),
        read: false,
      };
      set([alert, ...alerts].slice(0, MOST_ALERTS));
      rules.toast(alert, alert.href ? () => open(alert) : null);
      return alert;
    },
    /**
     * Keeps a file the user made, read, as its own toast already told of it: clicking it in the list runs `run`,
     * which saves it again.
     */
    file: (title: string, run: () => void) => {
      count += 1;
      const alert: Alert = {
        id: `alert-${count}`,
        kind: 'file',
        title,
        subject: null,
        href: null,
        run,
        at: now(),
        read: true,
      };
      set([alert, ...alerts].slice(0, MOST_ALERTS));
      return alert;
    },
    /** Marks an alert read and opens its page, or runs what it does. */
    open,
    markAllRead: () => set(alerts.map((item) => (item.read ? item : { ...item, read: true }))),
  };
};

/**
 * A notification of the API's inbox as an alert of the list. Its page is opened only if it is a path of this app, even
 * though the contract already refuses any other.
 */
export const fromServer = (item: InboxPage['items'][number]): Alert => ({
  id: item.id,
  kind: item.kind,
  title: item.title,
  subject: item.subject ? `${item.subject.type}:${item.subject.id}` : null,
  href: internalPath(item.href),
  run: null,
  at: item.at * 1000,
  read: item.read,
});

/** The inbox of the app. */
export const inbox = createInbox();
