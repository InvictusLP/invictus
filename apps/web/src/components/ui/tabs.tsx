'use client';

import { Tabs as TabsPrimitive } from 'radix-ui';
import { type ComponentProps, createContext, type RefObject, useContext, useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/cn';

// A tab list owns its last selected control, so several lists animate independently.
const TabsContext = createContext<{
  value: string | undefined;
  selectedTrigger: RefObject<HTMLElement | null>;
}>({ value: undefined, selectedTrigger: { current: null } });

function TabUnderline() {
  const ref = useRef<HTMLSpanElement>(null);
  const { selectedTrigger } = useContext(TabsContext);
  useLayoutEffect(() => {
    const indicator = ref.current;
    const next = indicator?.parentElement;
    const previous = selectedTrigger.current;
    selectedTrigger.current = next ?? null;
    if (!indicator || !next || !previous?.isConnected || previous === next) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Measure only on a selection change. The first paint needs no layout measurement or animation engine.
    const from = previous.getBoundingClientRect();
    const to = next.getBoundingClientRect();
    if (!to.width) return;
    const animation = indicator.animate(
      [
        { transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` },
        { transform: 'translateX(0) scaleX(1)' },
      ],
      { duration: 500, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation.cancel();
  }, [selectedTrigger]);
  return <span ref={ref} aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-white" />;
}

/** Text tabs. The two-pixel underline slides to the selected tab (DESIGN.md 7, Tabs). */
export function Tabs({ value, ...props }: ComponentProps<typeof TabsPrimitive.Root> & { value: string }) {
  const selectedTrigger = useRef<HTMLElement | null>(null);
  return (
    <TabsContext value={{ value, selectedTrigger }}>
      <TabsPrimitive.Root value={value} {...props} />
    </TabsContext>
  );
}

export function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn('flex h-full items-stretch gap-6', className)} {...props} />;
}

export function TabsTrigger({
  className,
  children,
  value,
  onPointerDown,
  onBlur,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger>) {
  const { value: selected } = useContext(TabsContext);
  return (
    <TabsPrimitive.Trigger
      value={value}
      data-subnav=""
      // Radix focuses a tab from its own pointer handler, which Chrome then takes for keyboard focus, so a click drew
      // the focus ring around the tab (owner, 2026-10-14: a red box on the sub bar after choosing a tab). A tab
      // focused by the pointer is marked and loses the ring (globals.css); one reached by the keyboard keeps it.
      // The handlers a wrapper passes in (a tooltip's) still run.
      onPointerDown={(event) => {
        event.currentTarget.setAttribute('data-pointer-focus', '');
        onPointerDown?.(event);
      }}
      onBlur={(event) => {
        event.currentTarget.removeAttribute('data-pointer-focus');
        onBlur?.(event);
      }}
      className={cn(
        'relative inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-body text-fg-dim transition-colors duration-200 ease-ui hover:text-white data-[state=active]:text-white',
        className,
      )}
      {...props}
    >
      {children}
      {selected === value ? <TabUnderline /> : null}
    </TabsPrimitive.Trigger>
  );
}

/** The panel of one tab. Only the selected one is in the page. */
export function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  // A view that comes in settles into place, as every arrival of content does (`content-enter`).
  return <TabsPrimitive.Content className={cn('content-enter outline-none', className)} {...props} />;
}

/** Tabs as a rail of rows down the side of a panel: on a narrow panel the rail lies across its top and scrolls. */
export function TabsRail({
  className,
  compact = false,
  ...props
}: ComponentProps<typeof TabsPrimitive.List> & { compact?: boolean }) {
  return (
    <TabsPrimitive.List
      className={cn(
        'flex shrink-0 gap-1 overflow-x-auto border-line border-b p-3',
        !compact && 'md:w-52 md:flex-col md:overflow-x-visible md:border-r md:border-b-0',
        className,
      )}
      {...props}
    />
  );
}

/** One row of a rail. The selected row has a faint fill and white text; nothing about it is red. */
export function TabsRailTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'flex h-9 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full px-3.5 text-left font-medium text-fg-soft transition-colors duration-200 ease-ui hover:bg-fill-2 hover:text-white data-[state=active]:bg-fill-4 data-[state=active]:text-white [&_svg]:size-4 [&_svg]:shrink-0',
        className,
      )}
      {...props}
    />
  );
}
