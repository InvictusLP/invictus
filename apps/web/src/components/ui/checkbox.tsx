'use client';

import * as Primitive from '@radix-ui/react-checkbox';
import { Check } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

/** A box that is ticked or not. Ticked is the light fill with a dark tick. */
export function Checkbox({ className, ...props }: ComponentProps<typeof Primitive.Root>) {
  return (
    <Primitive.Root
      className={cn(
        'flex size-4.5 shrink-0 items-center justify-center rounded-tag bg-fill-1 inset-ring inset-ring-edge transition duration-200 ease-ui hover:inset-ring-ring data-[state=checked]:bg-light data-[state=checked]:inset-ring-light',
        className,
      )}
      {...props}
    >
      <Primitive.Indicator>
        <Check aria-hidden className="size-3.5 stroke-3 text-ink" />
      </Primitive.Indicator>
    </Primitive.Root>
  );
}
