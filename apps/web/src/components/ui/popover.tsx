'use client';

import * as Primitive from '@radix-ui/react-popover';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';
import { FLOATING } from './panel';

export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;

/** A panel that opens from a control and floats over the page (`FLOATING`). */
export function PopoverContent({
  className,
  sideOffset = 10,
  align = 'end',
  ...props
}: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        sideOffset={sideOffset}
        align={align}
        collisionPadding={12}
        data-mobile-panel="popover"
        // The panel itself takes the focus when it opens, not its first control: a screen reader starts at the top of
        // the panel, and no tooltip of a control opens over the text.
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        // As wide as it is asked to be and as tall as its content, but never more than the room the screen has on
        // the side it opens to: on a small screen it narrows, and what does not fit scrolls inside it.
        className={cn(
          'z-50 flex max-h-(--radix-popover-content-available-height) w-88 max-w-(--radix-popover-content-available-width) flex-col overflow-hidden text-body text-fg outline-none',
          FLOATING,
          'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-1 data-[state=closed]:animate-out data-[state=open]:animate-in',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}

export function PopoverHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex h-12 shrink-0 items-center justify-between gap-3 border-line border-b px-4 font-medium text-white',
        className,
      )}
      {...props}
    />
  );
}
