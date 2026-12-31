'use client';

import type { AnnouncementBanner, AnnouncementLevel } from '@invictus/schemas';
import { ArrowRight, Info, OctagonAlert, TriangleAlert, X } from 'lucide-react';
import { type CSSProperties, useState } from 'react';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { useAnnouncements } from '../hooks/use-announcements';
import { closeBanner, useSeen } from '../model/seen';

// Each level in its colour of the theme (centred and as premium as the rest): a band of light
// that fades out to both sides, a hairline in the same colour, and a small tag that names the level.
const LOOK: Record<AnnouncementLevel, { icon: typeof Info; band: string; line: string; tag: string; name: string }> = {
  info: {
    icon: Info,
    band: 'from-accent/0 via-accent/14 to-accent/0',
    line: 'via-accent/45',
    tag: 'bg-accent/15 text-accent inset-ring-accent/30',
    name: 'News',
  },
  warning: {
    icon: TriangleAlert,
    band: 'from-caution/0 via-caution/14 to-caution/0',
    line: 'via-caution/45',
    tag: 'bg-caution/15 text-caution inset-ring-caution/30',
    name: 'Notice',
  },
  critical: {
    icon: OctagonAlert,
    band: 'from-neg/0 via-neg/18 to-neg/0',
    line: 'via-neg/55',
    tag: 'bg-neg/15 text-neg inset-ring-neg/30',
    name: 'Alert',
  },
};

/**
 * The bars over the top bar: an update of the servers, or anything else the team must tell every user now. They take
 * their own row and push the app down, so they cover no control. Each one stays until it is closed; a closed one stays
 * closed in this browser, and a new one (a new id) shows again. On a phone they share one row and take turns in it.
 */
export function AnnouncementBar() {
  const announcements = useAnnouncements();
  const seen = useSeen();
  const [at, setAt] = useState(0);
  // Nothing before the browser knows what was closed, so a closed bar never flashes in and out.
  if (!seen || !announcements.data) return null;
  const open = announcements.data.banners.filter((banner) => !seen.closed.includes(banner.id));
  if (open.length === 0) return null;
  const shown = at % open.length;
  return (
    <div className="max-h-[40dvh] shrink-0 overflow-y-auto max-md:grid max-md:grid-cols-[minmax(0,1fr)] max-md:overflow-hidden">
      {open.map((banner, index) => (
        <Bar
          key={banner.id}
          banner={banner}
          shown={index === shown}
          place={`${index + 1}/${open.length}`}
          onShow={() => setAt(index)}
          onNext={open.length > 1 ? () => setAt((index + 1) % open.length) : undefined}
        />
      ))}
    </div>
  );
}

/** How long a closed bar takes to fold away before it is gone. */
const FOLD_MS = 300;

/** How long a phone takes to glide through a message: a steady reading pace, and never less than a glance. */
const glideSeconds = (message: string) => Math.max(6, 3 + message.length * 0.09);

/**
 * One bar. It opens its row with a band of light crossing it once, and folds away when it is closed, giving the row back
 * to the app. On a phone every bar lies in the same row and only the shown one is seen: its text glides sideways, then
 * the next bar has its turn. The others stay in the page, so a screen reader is told each notice once.
 */
function Bar({
  banner,
  shown,
  place,
  onShow,
  onNext,
}: {
  banner: AnnouncementBanner;
  shown: boolean;
  place: string;
  onShow: () => void;
  onNext: (() => void) | undefined;
}) {
  const [closing, setClosing] = useState(false);
  const look = LOOK[banner.level];
  const Icon = look.icon;
  const external = banner.link?.url.startsWith('https://') ?? false;
  const close = () => {
    setClosing(true);
    // A timer, not `transitionend`: with reduced motion there is no transition to end.
    setTimeout(() => closeBanner(banner.id), FOLD_MS);
  };
  return (
    <div
      className={cn('fold max-md:[grid-area:1/1]', !shown && 'max-md:pointer-events-none max-md:opacity-0')}
      data-closing={closing ? '' : undefined}
    >
      <div
        role={banner.level === 'info' ? 'status' : 'alert'}
        className="group/notice relative isolate flex min-h-0 min-w-0 items-center justify-center overflow-hidden bg-panel px-11 max-md:gap-2 max-md:px-3"
      >
        <span aria-hidden className={cn('absolute inset-0 -z-10 bg-linear-to-r', look.band)} />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 -z-10 w-1/3 animate-sweep-once bg-linear-to-r from-transparent via-white/[0.07] to-transparent motion-reduce:hidden"
        />
        <span
          aria-hidden
          className={cn('absolute inset-x-0 bottom-0 h-px bg-linear-to-r from-transparent to-transparent', look.line)}
        />
        <div className="flex min-h-9 min-w-0 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 py-1.5 text-center text-fg-strong text-meta max-md:flex-1 max-md:flex-nowrap max-md:justify-start max-md:py-0">
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-pill px-1.5 py-0.5 font-semibold text-caps inset-ring',
              look.tag,
            )}
          >
            <Icon aria-hidden className="size-3" strokeWidth={2.2} />
            {look.name}
          </span>
          <div className="notice-window md:contents">
            <p
              className="notice-glide md:contents"
              data-shown={shown ? '' : undefined}
              style={{ '--glide': `${glideSeconds(banner.message)}s` } as CSSProperties}
              onAnimationIteration={onNext}
            >
              <span>{banner.message}</span>
              {banner.link ? (
                <a
                  href={banner.link.url}
                  onFocus={onShow}
                  // Reached by keyboard, the link scrolls into view; the text starts over once it is left.
                  onBlur={(event) => event.currentTarget.closest('.notice-window')?.scrollTo({ left: 0 })}
                  {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium text-white transition-colors duration-200 ease-ui hover:text-fg-soft"
                >
                  {banner.link.label}
                  <ArrowRight aria-hidden className="size-3" />
                </a>
              ) : null}
            </p>
          </div>
        </div>
        {onNext ? (
          <button
            type="button"
            aria-label={`Next notice, ${place.replace('/', ' of ')} shown`}
            data-next-notice
            onFocus={onShow}
            // Focus moves to the counter of the next bar, which shows that bar: it never stays on one that is hidden.
            onClick={(event) => {
              const bar = event.currentTarget.closest('.fold');
              const next = bar?.nextElementSibling ?? bar?.parentElement?.firstElementChild;
              next?.querySelector<HTMLElement>('[data-next-notice]')?.focus();
            }}
            className="num inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-seg text-caps text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white md:hidden"
          >
            {place}
          </button>
        ) : null}
        <Tooltip content="Close">
          <button
            type="button"
            aria-label="Close this notice"
            onFocus={onShow}
            onClick={close}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-seg text-fg-dim transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white md:absolute md:top-1/2 md:right-2 md:-translate-y-1/2 lg:right-3"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
