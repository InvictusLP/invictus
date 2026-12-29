'use client';

import { Command as Primitive } from 'cmdk';
import { Search } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/cn';

type CommandDialogProps = ComponentProps<typeof Primitive.Dialog> & { label: string };

/** The command palette: a dialog with a search field and a list that the keyboard moves through. */
export function CommandDialog({ className, label, children, ...props }: CommandDialogProps) {
  return (
    <Primitive.Dialog
      label={label}
      overlayClassName="fixed inset-0 z-50 bg-canvas/70 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0"
      // Centred in the window. The dialog box is the palette itself and no larger: Radix lets the
      // box take the pointer, so a box around the palette would swallow a press beside it, which must close it.
      contentClassName="fixed inset-x-4 top-1/2 z-50 mx-auto flex h-[min(39rem,calc(100dvh-2rem))] max-h-full max-w-4xl -translate-y-1/2 flex-col outline-none"
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface bg-linear-to-b from-white/[0.035] to-transparent to-40% text-body text-fg inset-ring inset-ring-edge',
        className,
      )}
      {...props}
    >
      {children}
    </Primitive.Dialog>
  );
}

/** The field of the palette. `aside` stands at its right end, such as a button that pastes. */
export function CommandInput({
  className,
  aside,
  ...props
}: ComponentProps<typeof Primitive.Input> & { aside?: ReactNode }) {
  return (
    <div className="flex h-14 shrink-0 items-center gap-3 border-line border-b pr-3 pl-4">
      <Search aria-hidden className="size-4 shrink-0 text-fg-soft" />
      <Primitive.Input
        className={cn(
          'h-full w-full bg-transparent font-medium text-white outline-none placeholder:font-normal',
          className,
        )}
        {...props}
      />
      {aside}
    </div>
  );
}

export function CommandList({ className, ...props }: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List className={cn('min-h-0 flex-1 overflow-y-auto p-1.5', className)} {...props} />;
}

export function CommandGroup({ className, ...props }: ComponentProps<typeof Primitive.Group>) {
  return (
    <Primitive.Group
      className={cn(
        '[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-fg-dim [&_[cmdk-group-heading]]:text-meta',
        className,
      )}
      {...props}
    />
  );
}

type CommandItemProps = ComponentProps<typeof Primitive.Item> & {
  /** `row` is a row of a list, tall enough for the two lines of a pool cell. */
  size?: 'line' | 'row';
};

export function CommandItem({ className, size = 'line', ...props }: CommandItemProps) {
  return (
    <Primitive.Item
      className={cn(
        'flex cursor-pointer select-none items-center gap-2.5 rounded-control px-2.5 transition-opacity duration-200 ease-ui data-[disabled=true]:pointer-events-none data-[selected=true]:bg-fill-3 data-[selected=true]:text-white data-[disabled=true]:opacity-45 data-[stale=true]:opacity-50 [&>svg]:size-4 [&>svg]:text-fg-soft',
        size === 'row' ? 'h-14 gap-3' : 'h-9',
        className,
      )}
      {...props}
    />
  );
}

/** A line of the list that says something and is not a choice: nothing was found, the search failed. */
export function CommandRow({ tone = 'neutral', ...props }: ComponentProps<'div'> & { tone?: 'neutral' | 'neg' }) {
  return (
    <div
      role="status"
      className={cn('flex min-h-14 items-center gap-3 px-3.5 py-3', tone === 'neg' ? 'text-neg' : 'text-fg-soft')}
      {...props}
    />
  );
}
