'use client';

import type { AnnouncementBanner, AnnouncementLevel } from '@invictus/schemas';
import { ArrowRight, Info, OctagonAlert, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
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
 * The bars over the top bar: an update of the servers, or anything else the team must tell every user now. Each one
 * stays until it is closed; a closed one stays closed in this browser, and a new one (a new id) shows again.
 */
export function AnnouncementBar() {
  const announcements = useAnnouncements();
  const seen = useSeen();
  // Nothing before the browser knows what was closed, so a closed bar never flashes in and out.
  if (!seen || !announcements.data) return null;
  const open = announcements.data.banners.filter((banner) => !seen.closed.includes(banner.id));
  if (open.length === 0) return null;
  return (
    <div className="absolute inset-x-0 bottom-12 z-40 in-[.mobile-shell:has(main_:focus-visible)]:top-0 in-[.mobile-shell:has(main_:focus-visible)]:bottom-auto h-fit max-h-[40dvh] overflow-y-auto lg:bottom-9">
      {open.map((banner) => (
        <Bar key={banner.id} banner={banner} />
      ))}
    </div>
  );
}

/** How long a closed bar takes to fold away before it is gone. */
const FOLD_MS = 300;

/**
 * One bar. It comes down from the top with a band of light crossing it once, and folds up when it is closed, without moving
 * the contents of the page.
 */
function Bar({ banner }: { banner: AnnouncementBanner }) {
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
    <div className="fold" data-closing={closing ? '' : undefined}>
      <div
        role={banner.level === 'info' ? 'status' : 'alert'}
        className="relative isolate flex min-h-0 animate-in items-center justify-center overflow-hidden bg-panel px-11 fade-in-0 slide-in-from-top-2 duration-500 ease-ui motion-reduce:animate-none"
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
        <p className="flex min-h-9 min-w-0 py-1.5 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center text-fg-strong text-meta">
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-pill px-1.5 py-0.5 font-semibold text-caps inset-ring',
              look.tag,
            )}
          >
            <Icon aria-hidden className="size-3" strokeWidth={2.2} />
            {look.name}
          </span>
          <span>{banner.message}</span>
          {banner.link ? (
            <a
              href={banner.link.url}
              {...(external ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
              className="inline-flex shrink-0 items-center gap-0.5 font-medium text-white transition-colors duration-200 ease-ui hover:text-fg-soft"
            >
              {banner.link.label}
              <ArrowRight aria-hidden className="size-3" />
            </a>
          ) : null}
        </p>
        <Tooltip content="Close">
          <button
            type="button"
            aria-label="Close this notice"
            onClick={close}
            className="absolute top-1/2 right-2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-seg text-fg-dim transition-colors duration-200 ease-ui hover:bg-fill-3 hover:text-white lg:right-3"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
