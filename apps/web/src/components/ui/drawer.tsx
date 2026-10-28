'use client';

import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './button';
import { DotField } from './dot-field';
import { Tooltip } from './tooltip';

export const Drawer = Dialog.Root;
export const DrawerTrigger = Dialog.Trigger;

type DrawerContentProps = ComponentProps<typeof Dialog.Content> & {
  title: string;
  /** What the drawer is for, read to a screen reader. */
  description: string;
  /** Beside the title: a count, or a status. */
  aside?: ReactNode;
  leading?: ReactNode;
  footer?: ReactNode;
};

/**
 * A panel that slides in from the right edge over a dimmed page, for a set of controls too large for a popover. Its
 * header and footer stay in place; only the part between them scrolls.
 */
export function DrawerContent({
  title,
  description,
  aside,
  leading,
  footer,
  className,
  children,
  ...props
}: DrawerContentProps) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-canvas/70 backdrop-blur-xs data-[state=closed]:animate-out data-[state=open]:animate-in" />
      <Dialog.Content
        data-mobile-panel="drawer"
        className={cn(
          // Its edge is a border, not an inset ring: a ring is painted under the content, so a sticky bar with a fill hid
          // the line at its sides (owner, 2026-10-15).
          'fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-edge border-x bg-panel text-body text-fg outline-none duration-300 ease-ui',
          'data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right data-[state=closed]:animate-out data-[state=open]:animate-in',
          className,
        )}
        // A press on a toast is not a press outside: the toast is where "Undo" is, and it must not close this.
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]')) event.preventDefault();
        }}
        {...props}
      >
        {/* The dots of the frame, behind the header only. */}
        <DotField pattern="halftone" className="inset-x-0 top-0 h-16" />
        <header className="relative flex h-16 shrink-0 items-center justify-between gap-3 border-line border-b pr-3 pl-5">
          <div className="relative flex items-center gap-2.5">
            {leading}
            <Dialog.Title className="font-semibold text-pair text-white">{title}</Dialog.Title>
            {aside}
          </div>
          <Dialog.Description className="sr-only">{description}</Dialog.Description>
          <Tooltip content="Close">
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X aria-hidden />
              </Button>
            </Dialog.Close>
          </Tooltip>
        </header>
        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer ? (
          <footer className="relative flex shrink-0 items-center gap-2 border-line border-t p-4">{footer}</footer>
        ) : null}
      </Dialog.Content>
    </Dialog.Portal>
  );
}

export const DrawerClose = Dialog.Close;

/** One group of controls in a drawer: its name, then the controls. Groups are split by hairlines. */
export function DrawerSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-line-soft border-b px-5 py-5 last:border-b-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-white">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
