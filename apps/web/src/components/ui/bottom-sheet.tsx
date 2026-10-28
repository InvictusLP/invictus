'use client';

import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';

type BottomSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  onClosed?: () => void;
  /** As tall as its content, up to the task sheet's height, for a short list such as the notifications. */
  fit?: boolean;
};

/**
 * One modal surface for a mobile task: fixed chrome, independently scrolling content, keyboard-aware height. Its head
 * says what it is and how to leave it (owner, 2026-10-23): the title, the line under it, and a close button, beside the
 * handle that can be dragged down.
 */
export function BottomSheet({ open, onOpenChange, title, description, children, onClosed, fit }: BottomSheetProps) {
  const content = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const height = viewport?.height ?? window.innerHeight;
      const bottom = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
      content.current?.style.setProperty('--sheet-viewport', `${height}px`);
      content.current?.style.setProperty('--sheet-bottom', `${bottom}px`);
    };
    measure();
    viewport?.addEventListener('resize', measure);
    viewport?.addEventListener('scroll', measure);
    return () => {
      viewport?.removeEventListener('resize', measure);
      viewport?.removeEventListener('scroll', measure);
    };
  }, [open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-canvas/70 backdrop-blur-xs data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          ref={content}
          data-mobile-panel="sheet"
          data-bottom-sheet
          data-fit={fit ? '' : undefined}
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            content.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current?.focus({ preventScroll: true });
            onClosed?.();
          }}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]'))
              event.preventDefault();
          }}
          className="fixed inset-x-0 z-50 mx-auto flex w-full flex-col overflow-hidden rounded-t-card border-edge border-t bg-panel text-body text-fg outline-none duration-300 ease-ui data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom md:max-w-2xl"
          style={{ '--sheet-drag': `${drag}px` } as CSSProperties}
        >
          <button
            type="button"
            aria-label="Dismiss panel"
            className="flex h-6 shrink-0 touch-none items-center justify-center"
            onPointerDown={(event) => {
              start.current = event.clientY;
              moved.current = false;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (start.current === null) return;
              const distance = Math.max(0, event.clientY - start.current);
              moved.current ||= distance > 8;
              setDrag(distance);
            }}
            onPointerUp={() => {
              if (drag > 80) onOpenChange(false);
              start.current = null;
              setDrag(0);
            }}
            onPointerCancel={() => {
              start.current = null;
              setDrag(0);
            }}
            onClick={() => {
              if (!moved.current) onOpenChange(false);
            }}
          >
            <span aria-hidden className="h-1 w-9 rounded-full bg-fill-5" />
          </button>
          <header className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2">
            <div className="flex min-w-0 flex-col">
              <Dialog.Title className="truncate font-semibold text-white">{title}</Dialog.Title>
              <Dialog.Description className="truncate text-fg-dim text-meta">{description}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-full text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white"
              >
                <X aria-hidden className="size-5" />
              </button>
            </Dialog.Close>
          </header>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
