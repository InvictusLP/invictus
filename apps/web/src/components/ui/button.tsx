import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/cn';

// The four buttons of DESIGN.md 7. `commit` is the single action after which funds move: at most one per screen.
const buttonVariants = cva(
  'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap font-semibold text-num transition duration-250 ease-ui disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-light text-ink hover:-translate-y-px hover:bg-white active:scale-95',
        // Disabled, it turns a quiet grey rather than a dim red (owner, 2026-10-23): the red is kept for when it can go.
        commit:
          'sheen bg-linear-to-b from-accent-top to-accent-bottom text-on-accent shadow-commit hover:-translate-y-px active:scale-95 disabled:bg-none disabled:bg-fill-3 disabled:text-fg-dim disabled:opacity-100 disabled:shadow-none',
        quiet: 'bg-raised text-fg inset-ring inset-ring-line hover:text-white hover:inset-ring-line-hover',
        // The fast path into a pool: a round chip of the base with the bolt in the brand red, as the zap amount of the
        // sub bar (owner, 2026-10-15), which opens out to show its amount in white when it is pointed at or focused.
        // Its outline warms towards the red; it is never the solid red of the one committing button.
        zap: 'group/zap bg-surface font-semibold text-white inset-ring inset-ring-line hover:bg-raised hover:inset-ring-accent/50 focus-visible:bg-raised focus-visible:inset-ring-accent/50 active:scale-95 [&_svg]:fill-current',
        // The ultra zap is its whole column (owner, 2026-10-24): no chip, only the bolt and the amount at rest; the
        // column lights, edged in the theme's red, when it is pointed at, focused or held.
        zapBare:
          'group/zap font-semibold text-white inset-ring inset-ring-transparent hover:bg-raised hover:inset-ring-accent/50 focus-visible:bg-raised focus-visible:inset-ring-accent/50 [&_svg]:fill-current',
        // A chip of the top bar: a label with a logo or a chevron, for example the chain filter.
        chip: 'bg-surface font-medium text-body text-fg inset-ring inset-ring-line hover:bg-raised hover:inset-ring-line-hover data-[state=open]:bg-raised',
        ghost: 'text-fg-soft hover:bg-fill-2 hover:text-white',
        // Leaving, as Sign out in the drawer: red words at rest, and the solid red once it is asked to be sure.
        dangerQuiet: 'bg-raised text-neg inset-ring inset-ring-line hover:inset-ring-line-hover',
        danger: 'bg-neg text-white inset-ring inset-ring-neg hover:brightness-110',
        icon: 'bg-surface text-fg-soft inset-ring inset-ring-line hover:bg-raised hover:text-white hover:inset-ring-line-hover',
      },
      // Every button is round, as the search field, the pills and the cards' buttons of Rewards (owner, 2026-10-15).
      size: {
        sm: 'h-6 rounded-full px-2.5',
        md: 'h-8 rounded-full px-3.5',
        lg: 'h-9 rounded-full px-4',
        full: 'h-10 w-full rounded-full px-4',
        // Persistent phone actions use a 48px touch target.
        touch: 'h-12 rounded-full px-5',
        touchFull: 'h-12 w-full rounded-full px-4',
        icon: 'size-9 rounded-full',
        iconTouch: 'size-11 rounded-full',
        // The zap in its four sizes (a setting, owner 2026-10-15), one step of height apart. `zapLg` is a pill that
        // shows its amount at rest, the ultra before it; `zapUltra` fills its column (owner, 2026-10-24).
        zapSm: 'h-7 min-w-7 rounded-full px-1.5 [&_svg]:size-3.5',
        zap: 'h-8 min-w-8 rounded-full px-2',
        zapLg: 'h-9 min-w-9 rounded-full px-3 [&_svg]:size-4.5',
        zapUltra: 'h-full min-h-9 w-full rounded-none px-3 [&_svg]:size-4.5',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export { buttonVariants };

type ButtonProps = ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ className, variant, size, asChild = false, type = 'button', ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp type={asChild ? undefined : type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
