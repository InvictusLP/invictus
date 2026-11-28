'use client';

import {
  ArrowLeftRight,
  Bell,
  ChartColumn,
  CheckCheck,
  CircleAlert,
  CircleCheck,
  Coins,
  Download,
  Info,
  KeyRound,
  LogIn,
  type LucideIcon,
  Sparkles,
  Target,
  TrendingUp,
  TriangleAlert,
} from 'lucide-react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { EmptyState } from '@/components/states/empty-state';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip } from '@/components/ui/tooltip';
import { useMediaQuery } from '@/hooks';
import { cn } from '@/lib/cn';
import { formatAge } from '@/lib/format';
import { useServerInbox } from '../hooks/use-server-inbox';
import { type Alert, type AlertKind, inbox } from '../model/inbox';
import { useInbox } from './alert-center';

/** Every kind the API can send has an icon and a colour: red for a loss, amber for care, green for good news. */
const KIND: Record<AlertKind, { Icon: LucideIcon; tone: string }> = {
  'out-of-range': { Icon: CircleAlert, tone: 'text-neg' },
  'back-in-range': { Icon: CircleCheck, tone: 'text-pos' },
  'near-edge': { Icon: TriangleAlert, tone: 'text-caution' },
  'fees-ready': { Icon: Coins, tone: 'text-pos' },
  'value-moved': { Icon: TrendingUp, tone: 'text-fg-soft' },
  'closed-elsewhere': { Icon: CircleAlert, tone: 'text-caution' },
  'price-level': { Icon: Target, tone: 'text-fg-soft' },
  'price-move': { Icon: TrendingUp, tone: 'text-fg-soft' },
  'pool-metric': { Icon: ChartColumn, tone: 'text-fg-soft' },
  'new-pool': { Icon: Sparkles, tone: 'text-fg-soft' },
  'token-change': { Icon: TriangleAlert, tone: 'text-caution' },
  transaction: { Icon: CircleCheck, tone: 'text-pos' },
  'funds-moved': { Icon: ArrowLeftRight, tone: 'text-caution' },
  'new-login': { Icon: LogIn, tone: 'text-caution' },
  'key-export': { Icon: KeyRound, tone: 'text-neg' },
  'source-stale': { Icon: TriangleAlert, tone: 'text-caution' },
  file: { Icon: Download, tone: 'text-fg-soft' },
  info: { Icon: Info, tone: 'text-fg-soft' },
};

/**
 * The bell of the top bar and its panel (DESIGN.md 7, Inbox): every alert the inbox kept, newest first, each with
 * the icon of its kind in its colour, what happened, and how long ago. An unread one has a small green dot, green
 * for new; the bell shows how many are unread on a crimson chip, with no
 * animation. Clicking an alert opens its page and marks it
 * read; "Mark all read" marks the rest.
 */
export function InboxMenu() {
  const local = useInbox();
  const server = useServerInbox();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const alerts = [...local, ...server.alerts].sort((a, b) => b.at - a.at);
  const serverIds = new Set(server.alerts.map((alert) => alert.id));
  // A notification of the API is marked read there; one of this tab, here.
  const pick = (alert: Alert) => {
    if (!serverIds.has(alert.id)) return inbox.open(alert);
    if (!alert.read) server.markRead(alert.id);
    if (alert.href) router.push(alert.href as Route);
  };
  // A dropdown on every screen (no sheet on a phone); there its rows are a touch target's height.
  const wide = useMediaQuery('(width >= 1024px)');
  const unread = local.filter((alert) => !alert.read).length + server.unread;
  const bell = (
    <Button
      variant="icon"
      size="icon"
      className="relative"
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
    >
      <Bell aria-hidden />
      {unread > 0 ? (
        <span
          aria-hidden
          className="num badge-pop absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-pill bg-light px-1 font-semibold text-ink text-meta"
        >
          {unread > 9 ? '9+' : unread}
        </span>
      ) : null}
    </Button>
  );
  const markAll = (
    <Button
      variant="ghost"
      size="sm"
      data-inline
      disabled={unread === 0}
      onClick={() => {
        inbox.markAllRead();
        if (server.unread > 0) server.markAllRead();
      }}
    >
      <CheckCheck aria-hidden />
      Mark all read
    </Button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Notifications">
        <PopoverTrigger asChild>{bell}</PopoverTrigger>
      </Tooltip>
      <PopoverContent>
        <PopoverHeader>
          Notifications
          {markAll}
        </PopoverHeader>
        <Alerts alerts={alerts} onPick={pick} onClose={() => setOpen(false)} tall={!wide} />
      </PopoverContent>
    </Popover>
  );
}

/** The alerts, newest first; on a phone each row is a touch target's height. */
function Alerts({
  alerts,
  onPick,
  onClose,
  tall = false,
}: {
  alerts: readonly Alert[];
  onPick: (alert: Alert) => void;
  onClose: () => void;
  tall?: boolean;
}) {
  const now = Date.now();
  if (alerts.length === 0)
    return <EmptyState>No notifications yet. The alerts you turn on in Settings appear here.</EmptyState>;
  const row = cn('flex w-full items-center gap-2.5 px-3', tall ? 'min-h-12 px-4' : 'h-10');
  return (
    <ul className="min-h-0 overflow-y-auto py-1">
      {alerts.map((alert) => {
        const { Icon, tone } = KIND[alert.kind];
        const line = (
          <>
            <span
              aria-hidden
              className={cn('size-1.5 shrink-0 rounded-full', alert.read ? 'bg-transparent' : 'bg-pos')}
            />
            <Icon aria-hidden className={cn('size-4 shrink-0', tone)} />
            <span className={cn('min-w-0 flex-1 truncate', alert.read ? 'text-fg-soft' : 'text-white')}>
              {alert.title}
            </span>
            <span className="num shrink-0 text-fg-dim text-meta">
              {formatAge(Math.max(1, Math.round((now - alert.at) / 1000)))}
            </span>
          </>
        );
        return (
          <li key={alert.id}>
            {alert.href || alert.run ? (
              <button
                type="button"
                className={cn(row, 'text-left transition-colors duration-200 hover:bg-fill-2')}
                onClick={() => {
                  onClose();
                  onPick(alert);
                }}
              >
                {line}
                <span className="sr-only">{alert.read ? '' : ', unread'}</span>
              </button>
            ) : (
              <div className={row}>{line}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
