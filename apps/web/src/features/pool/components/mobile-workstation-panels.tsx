'use client';

import { type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';
import { Group, type GroupImperativeHandle, type Layout, Panel } from 'react-resizable-panels';
import { ResizeHandle } from '@/components/ui/resize-handle.tsx';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useWorkstationPanes, WorkstationPane, WorkstationPaneToggle } from '@/components/ui/workstation-pane.tsx';
import { cn } from '@/lib/cn';

const LABELS = ['Chart', 'Sections'] as const;
const COLLAPSED_SIZES = [0, 48] as const;
const TABS = [
  ['positions', 'Positions'],
  ['orders', 'Orders'],
  ['history', 'History'],
  ['overview', 'Overview'],
  ['token', 'Token'],
  ['metrics', 'Metrics'],
] as const;
/** The tabs of the sections pane, so the one last chosen can be kept. */
export const MOBILE_TABS = TABS.map(([value]) => value);
// Below this available height, two open panes leave neither enough room to work.
const SPLIT_HEIGHT = 480;

/** A short screen focuses one task. The section tabs remain reachable even with their content folded away. */
export function MobileWorkstationPanels({
  chart,
  tab,
  onTabChange,
  children,
}: {
  chart: ReactNode;
  tab: string;
  onTabChange: (tab: string) => void;
  children: ReactNode;
}) {
  const [chartPane, sectionsPane] = useWorkstationPanes(LABELS, COLLAPSED_SIZES);
  const element = useRef<HTMLDivElement>(null);
  const group = useRef<GroupImperativeHandle>(null);
  const split = useRef<Layout | null>(null);
  const lastFocus = useRef<'chart' | 'sections'>('chart');
  const chartId = chartPane?.id;
  const sectionsId = sectionsPane?.id;

  const focus = useCallback(
    (target: 'chart' | 'sections') => {
      if (!chartId || !sectionsId) return;
      const height = element.current?.clientHeight ?? 0;
      if (!height) return;
      const rail = (COLLAPSED_SIZES[1] / height) * 100;
      group.current?.setLayout({
        [chartId]: target === 'chart' ? 100 - rail : 0,
        [sectionsId]: target === 'chart' ? rail : 100,
      });
    },
    [chartId, sectionsId],
  );
  const restore = () => {
    if (!chartPane || !sectionsPane) return;
    group.current?.setLayout(split.current ?? { [chartPane.id]: 52, [sectionsPane.id]: 48 });
  };
  const showSections = () => {
    lastFocus.current = 'sections';
    if ((element.current?.clientHeight ?? 0) < SPLIT_HEIGHT) focus('sections');
    else if (sectionsPane?.hidden) restore();
  };

  useLayoutEffect(() => {
    const node = element.current;
    if (!node || !chartId || !sectionsId) return;
    let compact = false;
    const measure = () => {
      const next = node.clientHeight < SPLIT_HEIGHT;
      if (next && !compact) {
        const layout = group.current?.getLayout();
        const bothOpen =
          layout &&
          (layout[chartId] ?? 0) > 0 &&
          ((layout[sectionsId] ?? 0) / 100) * node.clientHeight > COLLAPSED_SIZES[1] + 1;
        if (bothOpen) focus(lastFocus.current);
      }
      compact = next;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
    // Pane ids stay stable; reading the group avoids resetting a user's layout on each live tick.
  }, [chartId, sectionsId, focus]);

  if (!chartPane || !sectionsPane) return null;
  return (
    <Tabs
      data-mobile-workstation-panels
      value={tab}
      onValueChange={(value) => {
        onTabChange(value);
        showSections();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <Group
        elementRef={element}
        groupRef={group}
        orientation="vertical"
        className="min-h-0 flex-1"
        resizeTargetMinimumSize={{ coarse: 44, fine: 24 }}
        onLayoutChanged={(layout) => {
          const height = element.current?.clientHeight ?? 0;
          if ((layout[chartPane.id] ?? 0) > 0 && ((layout[sectionsPane.id] ?? 0) / 100) * height > 49)
            split.current = layout;
        }}
      >
        <WorkstationPane
          pane={chartPane}
          defaultSize="52"
          minSize="30"
          inset
          collapseToward="up"
          controlPlacement="top-0.5 right-3.5 size-10 bg-panel"
          onToggle={() => {
            lastFocus.current = 'sections';
            focus('sections');
          }}
        >
          {chart}
        </WorkstationPane>
        {!chartPane.hidden && !sectionsPane.hidden ? (
          <ResizeHandle across touch quiet label="Resize chart and sections" />
        ) : null}
        <Panel
          id={sectionsPane.id}
          panelRef={sectionsPane.panelRef}
          onResize={sectionsPane.onResize}
          collapsible
          collapsedSize={COLLAPSED_SIZES[1]}
          minSize="35"
          className="relative flex min-h-0 flex-col"
        >
          <div className="flex h-12 shrink-0 items-center border-line border-b bg-app px-3">
            <div className="scroll-quiet h-full min-w-0 flex-1 overflow-x-auto">
              <TabsList aria-label="Workstation" className="w-max">
                {TABS.map(([value, label]) => (
                  <TabsTrigger key={value} value={value} onClick={showSections} className="min-h-11">
                    {label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            {chartPane.hidden ? (
              <WorkstationPaneToggle
                pane={chartPane}
                collapseToward="up"
                placement="static size-11 shrink-0"
                onToggle={() => {
                  lastFocus.current = 'chart';
                  if ((element.current?.clientHeight ?? 0) < SPLIT_HEIGHT) focus('chart');
                  else restore();
                }}
              />
            ) : (
              <WorkstationPaneToggle
                pane={sectionsPane}
                collapseToward="down"
                placement="static size-11 shrink-0"
                onToggle={() => {
                  if (sectionsPane.hidden) showSections();
                  else {
                    lastFocus.current = 'chart';
                    focus('chart');
                  }
                }}
              />
            )}
          </div>
          <div
            data-workstation-sections
            hidden={sectionsPane.hidden}
            inert={sectionsPane.hidden}
            className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', sectionsPane.hidden && 'hidden')}
          >
            {children}
          </div>
        </Panel>
      </Group>
    </Tabs>
  );
}
