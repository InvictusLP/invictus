'use client';

import * as Primitive from '@radix-ui/react-switch';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

/** An on or off setting that takes effect at once. On is the light fill; nothing about it is red. */
export function Switch({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      className={cn(
        'inline-flex h-5 w-9 shrink-0 items-center rounded-pill bg-fill-5 p-0.5 inset-ring inset-ring-line transition-colors duration-200 ease-ui data-[state=checked]:bg-light',
        className,
      )}
      {...props}
    >
      <Primitive.Thumb className="size-4 rounded-full bg-fg-soft transition-transform duration-250 ease-ui data-[state=checked]:translate-x-4 data-[state=checked]:bg-ink" />
    </Primitive.Root>
  );
}
