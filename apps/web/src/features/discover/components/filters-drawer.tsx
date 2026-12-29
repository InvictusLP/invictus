'use client';
import { SlidersHorizontal } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerTrigger } from '@/components/ui/drawer';
import { Tooltip } from '@/components/ui/tooltip';
import type { FiltersDrawerProps } from './filter-content';
import { activeFilters } from './filters';

const loadFilters = () => import('./filter-content');
const FilterContent = dynamic(() => loadFilters().then((m) => m.FilterContent));

export function FiltersDrawer(props: FiltersDrawerProps) {
  const [open, setOpen] = useState<boolean | null>(null);
  const active = activeFilters(props.value);
  return (
    <Drawer open={open === true} onOpenChange={setOpen}>
      <Tooltip content="Filter pools">
        <DrawerTrigger asChild>
          <Button
            variant="icon"
            size="icon"
            aria-label={active > 0 ? `Filters, ${active} set` : 'Filters'}
            className="relative"
            onFocus={loadFilters}
            onPointerEnter={loadFilters}
          >
            <SlidersHorizontal aria-hidden />
            {active > 0 ? (
              <span className="num -top-1.5 -right-1.5 absolute flex h-4.5 min-w-4.5 items-center justify-center rounded-pill bg-light px-1 font-semibold text-caps text-ink">
                {active}
              </span>
            ) : null}
          </Button>
        </DrawerTrigger>
      </Tooltip>

      {open !== null ? <FilterContent {...props} open={open} /> : null}
    </Drawer>
  );
}
