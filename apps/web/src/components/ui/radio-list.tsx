'use client';

import * as RadioGroup from '@radix-ui/react-radio-group';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

type RadioListProps<T extends string> = {
  value: T;
  onValueChange: (value: T) => void;
  /** Each choice: what is written on its left, and a figure or a note on its right. */
  options: readonly { value: T; label: ReactNode; aside?: ReactNode; disabled?: boolean }[];
  'aria-label': string;
};

/**
 * A short list of choices, one to a row, of which exactly one is chosen (DESIGN.md 7, Choice list). The list stands
 * in a track, as a segmented control does, and the chosen row is the lighter fill with a ring that has a white
 * centre; nothing about it is red.
 */
export function RadioList<T extends string>({ value, onValueChange, options, ...props }: RadioListProps<T>) {
  return (
    <RadioGroup.Root
      value={value}
      onValueChange={(next) => onValueChange(next as T)}
      className="flex w-full flex-col gap-0.5 rounded-control bg-fill-2 p-0.5"
      {...props}
    >
      {options.map((option) => (
        <RadioGroup.Item
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          className={cn(
            'group/choice flex h-8 items-center gap-2.5 rounded-seg px-2.5 text-left text-fg-soft transition-colors duration-200 ease-ui hover:text-white',
            'data-[state=checked]:bg-fill-5 data-[state=checked]:text-white',
            // A choice that is not open yet stays in the list, greyed, and takes no pointer or key.
            'data-disabled:pointer-events-none data-disabled:opacity-40',
          )}
        >
          <span
            aria-hidden
            className="flex size-3.5 shrink-0 items-center justify-center rounded-full inset-ring inset-ring-ring group-data-[state=checked]/choice:inset-ring-white"
          >
            <RadioGroup.Indicator className="size-1.5 rounded-full bg-white" />
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-2 truncate font-medium text-meta">{option.label}</span>
          {option.aside}
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
