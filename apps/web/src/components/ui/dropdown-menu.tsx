'use client';

import * as Primitive from '@radix-ui/react-dropdown-menu';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';
import { FLOATING } from './panel';

export const DropdownMenu = Primitive.Root;
export const DropdownMenuTrigger = Primitive.Trigger;

/** A menu that floats over content (`FLOATING`), no shadow (DESIGN.md 5); what does not fit the screen scrolls. */
export function DropdownMenuContent({ className, sideOffset = 8, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(
          'z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-36 overflow-y-auto p-1 text-body text-fg',
          FLOATING,
          'data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=open]:animate-in',
          className,
        )}
        {...props}
      />
    </Primitive.Portal>
  );
}

const itemClass =
  'relative flex h-8 cursor-default select-none items-center gap-2.5 rounded-control px-2.5 outline-none data-[disabled]:pointer-events-none data-[highlighted]:bg-fill-3 data-[highlighted]:text-white data-[disabled]:opacity-45 [&_svg]:size-4 [&_svg]:text-fg-soft';

/**
 * The mark of a choice, before its words: the ring of a choice list (DESIGN.md 7, Choice list), white with a white
 * centre when the row is chosen. A menu of one choice and a menu of several draw the same mark, so every menu reads
 * the same way; which of the two it is, is in the role of the row.
 */
function ChoiceMark() {
  return (
    <span
      aria-hidden
      className="flex size-3.5 shrink-0 items-center justify-center rounded-full inset-ring inset-ring-ring transition-shadow duration-200 ease-ui group-data-[state=checked]/choice:inset-ring-white"
    >
      <Primitive.ItemIndicator className="size-1.5 rounded-full bg-white" />
    </span>
  );
}

const choiceClass = cn(itemClass, 'group/choice text-fg-soft data-[state=checked]:text-white');

/** A row of a menu where several rows may be chosen. */
export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof Primitive.CheckboxItem>) {
  return (
    <Primitive.CheckboxItem className={cn(choiceClass, className)} {...props}>
      <ChoiceMark />
      {children}
    </Primitive.CheckboxItem>
  );
}

/** A row of a menu that does something: an icon, then its words. `danger` is a way out, such as signing out. */
export function DropdownMenuItem({
  className,
  danger = false,
  ...props
}: ComponentProps<typeof Primitive.Item> & { danger?: boolean }) {
  return (
    <Primitive.Item
      className={cn(itemClass, 'text-fg', danger && 'text-neg data-[highlighted]:text-neg [&_svg]:text-neg', className)}
      {...props}
    />
  );
}

/** A hairline between two groups of a menu. */
export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Primitive.Separator>) {
  return <Primitive.Separator className={cn('-mx-1 my-1 h-px bg-line-soft', className)} {...props} />;
}

export const DropdownMenuRadioGroup = Primitive.RadioGroup;

/** A row of a menu where exactly one row is chosen. */
export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Primitive.RadioItem>) {
  return (
    <Primitive.RadioItem className={cn(choiceClass, className)} {...props}>
      <ChoiceMark />
      {children}
    </Primitive.RadioItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof Primitive.Label>) {
  return <Primitive.Label className={cn('px-2.5 pt-1.5 pb-1 text-fg-dim text-meta', className)} {...props} />;
}
