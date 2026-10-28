import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

/** A text field: 34px, a faint fill and a hairline that strengthens on hover and focus (DESIGN.md 7, Inputs). */
export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      className={cn(
        'h-9 w-full min-w-0 rounded-input bg-fill-1 px-3 font-medium text-body text-white inset-ring inset-ring-line transition duration-400 ease-ui placeholder:font-normal hover:inset-ring-line-hover focus:inset-ring-ring focus-visible:outline-none aria-invalid:inset-ring-neg disabled:opacity-45',
        className,
      )}
      {...props}
    />
  );
}
