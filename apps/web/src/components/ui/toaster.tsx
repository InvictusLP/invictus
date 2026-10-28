'use client';

import { Toaster as Sonner } from 'sonner';

/**
 * Where toasts appear: the top of the whole app, in the middle of the window, 16px from its edge, over the frame of
 * the terminal and over any drawer or dialog (owner, 2026-10-13). They are a layer of their own, above everything,
 * not a part of the top bar. They stack: the newest in front, up to two more showing as plates under it, and the
 * stack spreads out while the pointer or the focus is on it. At most three are shown; each is drawn by `toast.tsx`, so this sets
 * no look of its own.
 */
export function Toaster() {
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
