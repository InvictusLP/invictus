'use client';

import {
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  type LucideIcon,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import { Toaster as Sonner, toast } from 'sonner';
import { cn } from '@/lib/cn';
import type { Notice, ToastStep } from './notice';

type Kind = Notice['kind'];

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
 * Where toasts appear: the top of the whole app, in the middle of the window, 16px from its edge, over the frame of
 * the terminal and over any drawer or dialog. They are a layer of their own, above everything,
 * not a part of the top bar. They stack: the newest in front, up to two more showing as plates under it, and the
 * stack spreads out while the pointer or the focus is on it. At most three are shown; each is drawn by `toast.tsx`, so this sets
 * no look of its own.
 */
export function Toaster({ connect }: { connect: (show: (event: Notice | string) => void) => () => void }) {
  useEffect(
    () =>
      connect((event) => {
        if (typeof event === 'string') toast.dismiss(event);
        else notify(event);
      }),
    [connect],
  );
  return (
    <Sonner
      theme="dark"
      position="top-center"
      offset={{ top: 16 }}
      mobileOffset={{ top: 16, left: 16, right: 16 }}
      // The step between two toasts: how far one shows under the one before it in a stack, and the space between
      // them when the stack is spread.
      gap={10}
      visibleToasts={3}
      toastOptions={{ unstyled: true }}
    />
  );
}
