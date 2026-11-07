'use client';

import * as Primitive from '@radix-ui/react-hover-card';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { cn } from '@/lib/cn';
import { FLOATING } from './panel';

type HoverCardProps = {
  /** What the card is about: one control. It opens the card when it is pointed at, focused or clicked. */
  children: ReactNode;
  content: ReactNode;
  side?: ComponentProps<typeof Primitive.Content>['side'];
  align?: ComponentProps<typeof Primitive.Content>['align'];
  className?: string;
};

/**
 * A small card of details beside a control (DESIGN.md 7, Hover card). It opens when the control is pointed at or
 * focused, stays while the pointer is on the card, so what is in it can be clicked, and closes with Escape. A click
 * or a tap opens it too, for a screen that has no pointer to hover with. A control that has a card has no tooltip.
 */
export function HoverCard({ children, content, side = 'bottom', align = 'end', className }: HoverCardProps) {
  const [open, setOpen] = useState(false);
  return (
    <Primitive.Root open={open} onOpenChange={setOpen} openDelay={120} closeDelay={80}>
      <Primitive.Trigger asChild onClick={() => setOpen(true)}>
        {children}
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className={cn(
            'z-50 w-64 max-w-(--radix-hover-card-content-available-width) p-3.5 text-body text-fg',
            FLOATING,
            'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=open]:animate-in',
            className,
          )}
        >
          {content}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}
