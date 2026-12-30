'use client';

import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, type LucideIcon } from 'lucide-react';
import { type ComponentProps, createRef, type ReactNode, useId, useMemo, useState } from 'react';
import { type LayoutStorage, Panel, type PanelImperativeHandle, type PanelSize } from 'react-resizable-panels';
import { cn } from '@/lib/cn';
import { PANEL } from './panel';
import { Tooltip } from './tooltip';

export type WorkstationPaneControl = {
  id: string;
  label: string;
  hidden: boolean;
  panelRef: React.RefObject<PanelImperativeHandle | null>;
  onResize: (size: PanelSize) => void;
};

/**
 * Where the sizes of the workstation panes are kept, so a pane minimized or resized stays so on the next pool and the
 * next visit. Storage that is not there (the server) or refuses (a private window) only means nothing is kept.
 */
export const paneLayoutStorage: LayoutStorage = {
  getItem: (key) => {
    try {
      return typeof window === 'undefined' ? null : window.localStorage.getItem(`invictus:${key}`);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      window.localStorage.setItem(`invictus:${key}`, value);
    } catch {}
  },
};

/**
 * Size is owned by the resizable panel, so drag-to-collapse and button collapse have the same state. With a `scope`,
 * the panes' ids are the same on every page, so a layout kept under them is found again.
 */
export function useWorkstationPanes(labels: readonly string[], collapsedSizes: readonly number[] = [], scope?: string) {
  const generated = useId();
  const prefix = scope ?? generated;
  const refs = useMemo(() => labels.map(() => createRef<PanelImperativeHandle>()), [labels]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  return labels.map(
    (label, index): WorkstationPaneControl => ({
      id: `${prefix}-${index}`,
      label,
      hidden: hidden.has(label),
      panelRef: refs[index] ?? createRef<PanelImperativeHandle>(),
      onResize: (size) =>
        setHidden((previous) => {
          const collapsed = size.inPixels <= (collapsedSizes[index] ?? 0) + 0.5;
          if (previous.has(label) === collapsed) return previous;
          const next = new Set(previous);
          if (collapsed) next.add(label);
          else next.delete(label);
          return next;
        }),
    }),
  );
}

/** How long a pane takes to slide to its new size; the CSS of `[data-panes-easing]` runs a little shorter. */
const EASING_MS = 360;
const easingEnds = new WeakMap<Element, number>();

/**
 * Lets the panes around `from` slide to the sizes a toggle gives them, for as long as that takes; a drag that starts
 * after it follows the pointer again.
 */
const easePanes = (from: Element) => {
  const root = from.closest('main') ?? document.body;
  root.setAttribute('data-panes-easing', '');
  window.clearTimeout(easingEnds.get(root));
  easingEnds.set(
    root,
    window.setTimeout(() => root.removeAttribute('data-panes-easing'), EASING_MS),
  );
};

/** Plain arrows use the existing toolbar space; a collapsed pane restores from its neighbour's toolbar. */
export function WorkstationPaneToggle({
  pane,
  collapseToward = 'left',
  placement,
  onToggle,
  icon,
}: {
  pane: WorkstationPaneControl;
  collapseToward?: 'left' | 'right' | 'up' | 'down';
  placement?: string;
  onToggle?: () => void;
  /** What a minimized pane shows in place of the arrow that brings it back: its own mark. */
  icon?: LucideIcon;
}) {
  const horizontal = collapseToward === 'left' || collapseToward === 'right';
  const backward = collapseToward === 'left' || collapseToward === 'up';
  const reverse = backward !== pane.hidden;
  const Arrow =
    pane.hidden && icon
      ? icon
      : horizontal
        ? reverse
          ? ChevronLeft
          : ChevronRight
        : reverse
          ? ChevronUp
          : ChevronDown;
  const action = `${pane.hidden ? 'Expand' : 'Minimize'} ${pane.label} panel`;
  return (
    <Tooltip content={action}>
      <button
        type="button"
        aria-label={action}
        aria-controls={pane.id}
        aria-expanded={!pane.hidden}
        onClick={(event) => {
          easePanes(event.currentTarget);
          if (onToggle) onToggle();
          else if (pane.hidden) pane.panelRef.current?.expand();
          else pane.panelRef.current?.collapse();
        }}
        className={cn(
          'absolute z-40 flex size-6 items-center justify-center rounded-control text-fg-soft transition-colors duration-200 hover:text-white',
          placement,
        )}
      >
        <Arrow aria-hidden className="size-3.5" />
      </button>
    </Tooltip>
  );
}

export function WorkstationPane({
  pane,
  children,
  frame = true,
  inset = false,
  minimizeDisabled = false,
  collapseToward = 'left',
  controls = true,
  controlPlacement,
  onToggle,
  ...props
}: Omit<ComponentProps<typeof Panel>, 'panelRef' | 'onResize'> & {
  pane: WorkstationPaneControl;
  children: ReactNode;
  frame?: boolean;
  inset?: boolean;
  minimizeDisabled?: boolean;
  collapseToward?: 'left' | 'right' | 'up' | 'down';
  controls?: boolean | 'inline';
  /** An unused part of the existing toolbar, so the control never covers a value or adds a header. */
  controlPlacement?: string;
  onToggle?: () => void;
}) {
  return (
    <Panel
      {...props}
      id={pane.id}
      panelRef={pane.panelRef}
      onResize={pane.onResize}
      collapsible={controls !== false && !minimizeDisabled}
      collapsedSize="0px"
      className={cn('relative flex min-h-0 min-w-0 flex-col', inset && 'px-3', props.className)}
    >
      {frame ? (
        <section
          aria-label={pane.label}
          hidden={pane.hidden}
          aria-hidden={pane.hidden || undefined}
          inert={pane.hidden}
          className={cn(
            PANEL,
            'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden after:pointer-events-none after:absolute after:inset-0 after:z-30 after:rounded-panel after:inset-ring after:inset-ring-line',
            pane.hidden && 'hidden',
          )}
        >
          {children}
        </section>
      ) : (
        <div
          hidden={pane.hidden}
          inert={pane.hidden}
          className={cn('flex min-h-0 flex-1 flex-col', pane.hidden && 'hidden')}
        >
          {children}
        </div>
      )}
      {controls === true && !pane.hidden && !minimizeDisabled ? (
        <WorkstationPaneToggle
          pane={pane}
          collapseToward={collapseToward}
          placement={controlPlacement ?? ''}
          {...(onToggle ? { onToggle } : {})}
        />
      ) : null}
    </Panel>
  );
}
