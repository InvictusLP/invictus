'use client';

import { X } from 'lucide-react';
import { Dialog as Primitive } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Button } from './button';
import { DotField } from './dot-field';
import { Tooltip } from './tooltip';

export const Dialog = Primitive.Root;
export const DialogClose = Primitive.Close;

type DialogContentProps = ComponentProps<typeof Primitive.Content> & {
  title: string;
  /** What the dialog is for, read to a screen reader. */
  description: string;
  footer?: ReactNode;
};

/**
 * A panel in the middle of a dimmed page, for a task that needs the user's whole attention for a moment (DESIGN.md 7,
 * Dialog). It is built like the drawer: the same header with the dots of the frame, a part that scrolls, and a footer
 * that stays in place. The body between them is laid out by its content, which scrolls the part that needs to.
 */
export function DialogContent({ title, description, footer, className, children, ...props }: DialogContentProps) {
  return (
    <Primitive.Portal>
      <Primitive.Overlay className="data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-canvas/70 backdrop-blur-xs data-[state=closed]:animate-out data-[state=open]:animate-in" />
      {/* The frame that centres the panel takes no pointer itself, so a click beside the panel reaches the overlay. */}
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
        <Primitive.Content
          data-mobile-panel="dialog"
          className={cn(
            // The light from the top edge of every card (owner, 2026-10-15).
            'pointer-events-auto relative flex h-160 max-h-full w-full max-w-4xl flex-col overflow-hidden rounded-card bg-panel bg-linear-to-b from-white/[0.035] to-transparent to-40% text-body text-fg inset-ring inset-ring-edge outline-none duration-300 ease-ui',
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=open]:animate-in',
            className,
          )}
          // The panel itself takes the focus when it opens, not its first control, as a popover does: a screen reader
          // starts at the top of the panel, and the tooltip of the close button does not open and take the first
          // press of Escape.
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          // A press on a toast is not a press outside: the toast is where "Undo" is, and it must not close this.
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]'))
              event.preventDefault();
          }}
          {...props}
        >
          <DotField pattern="halftone" className="inset-x-0 top-0 h-16" />
          <header className="relative flex h-16 shrink-0 items-center justify-between gap-3 pr-3 pl-5">
            <Primitive.Title className="font-semibold text-pair text-white">{title}</Primitive.Title>
            <Primitive.Description className="sr-only">{description}</Primitive.Description>
            <Tooltip content="Close">
              <Primitive.Close asChild>
                <Button variant="ghost" size="icon" aria-label="Close">
                  <X aria-hidden />
                </Button>
              </Primitive.Close>
            </Tooltip>
          </header>
          {/* The body does not scroll by itself: what is in it decides which part of it does. */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-line border-t">{children}</div>
          {footer ? (
            <footer className="flex shrink-0 items-center gap-2 border-line border-t p-4">{footer}</footer>
          ) : null}
        </Primitive.Content>
      </div>
    </Primitive.Portal>
  );
}
