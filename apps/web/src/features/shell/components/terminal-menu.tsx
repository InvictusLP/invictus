'use client';
import { Menu } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Drawer, DrawerTrigger } from '@/components/ui/drawer';
import { useMediaQuery } from '@/hooks';

const loadMenu = () => import('./menu-content');
const MenuContent = dynamic(() => loadMenu().then((m) => m.MenuContent));

export function TerminalMenu() {
  const wide = useMediaQuery('(width >= 1024px)');
  const [open, setOpen] = useState(false);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (wide) setOpen(false);
  }, [wide]);
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (next) setGeneration((previous) => previous + 1);
        setOpen(next);
      }}
    >
      <DrawerTrigger asChild>
        <button
          type="button"
          aria-label="Terminal menu"
          onPointerEnter={loadMenu}
          onFocus={loadMenu}
          className="order-last flex size-11 shrink-0 items-center justify-center rounded-control text-fg lg:hidden"
        >
          <Menu aria-hidden className="size-5" />
        </button>
      </DrawerTrigger>

      {generation > 0 ? <MenuContent key={generation} setOpen={setOpen} /> : null}
    </Drawer>
  );
}
