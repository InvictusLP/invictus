import type { ComponentProps, ReactNode } from 'react';
import { DotField } from '@/components/ui/dot-field';
import { AnnouncementBar } from '@/features/announcements/components/announcement-bar';
import { UpdatesDialog } from '@/features/announcements/components/updates-dialog';
import { cn } from '@/lib/cn';
import { FrameScope } from './frame-context.tsx';
import { StatusBar } from './status-bar';
import { TopBar } from './top-bar';

/**
 * The application frame: top bar, the page, status bar. It fills the viewport and only the page scrolls, so the bars
 * stay where they are. Regions are separated by a hairline, never by a gap or a shadow (DESIGN.md 4).
 */
export function AppFrame({ children }: { children: ReactNode }) {
  return (
    <FrameScope>
      <MobileShell notice={<AnnouncementBar />} header={<TopBar />} status={<StatusBar />}>
        {children}
      </MobileShell>
      <UpdatesDialog />
    </FrameScope>
  );
}

/** One responsive tree: changing viewport never remounts the page or its dialogs. */
function MobileShell({
  notice,
  header,
  status,
  children,
}: {
  notice: ReactNode;
  header: ReactNode;
  status: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mobile-shell relative isolate flex h-dvh flex-col overflow-hidden bg-app">
      {/* The bars of the team's notices sit over the top bar and push it down, dots and all. */}
      {notice}
      <div className="relative isolate shrink-0">
        {/* Decoration only: faint dots behind the top bar, fading out to the right and before the bar ends. */}
        <DotField pattern="halftone" className="inset-x-0 top-0 -z-10 h-16" />
        {header}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {status}
    </div>
  );
}

/** The 52px bar under the top bar: tabs on the left, tools on the right. */
export function SubBar({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        // On a narrow screen the bar scrolls sideways instead of cutting its tools off.
        'flex h-13 shrink-0 items-center justify-between gap-4 overflow-x-auto border-line border-b px-5',
        className,
      )}
      {...props}
    />
  );
}

/** The part of a page that scrolls. */
export function PageBody({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', className)} {...props} />;
}
