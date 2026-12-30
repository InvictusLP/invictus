'use client';

import { Settings } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip } from '@/components/ui/tooltip';

const loadControls = () => import('./settings-controls');
const loadSettings = () => import('./settings-dialog');
const QuickSettingsRows = dynamic(() => import('./settings-controls').then((module) => module.QuickSettingsRows));
const SettingsDialog = dynamic(() => import('./settings-dialog').then((module) => module.SettingsDialog));

/**
 * The settings that are changed often, opened in place from the top bar: the two slippages, the speed and the ready
 * price ranges (tidy), one line each with the name at the left and the control at the right. The
 * hints, the range's edges and everything else are in "All settings", the dialog that holds every setting.
 */
export function QuickSettings() {
  const [open, setOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip content="Quick settings">
          <PopoverTrigger asChild>
            <Button
              variant="icon"
              size="icon"
              aria-label="Quick settings"
              onFocus={loadControls}
              onPointerEnter={loadControls}
            >
              <Settings aria-hidden />
            </Button>
          </PopoverTrigger>
        </Tooltip>
        <PopoverContent className="w-96">
          <PopoverHeader className="shrink-0">
            Quick settings
            <Button
              variant="chip"
              onFocus={loadSettings}
              onPointerEnter={loadSettings}
              size="sm"
              onClick={() => {
                // One panel at a time: the popover gives way to the dialog.
                setOpen(false);
                setDialogOpen(true);
              }}
            >
              All settings
            </Button>
          </PopoverHeader>
          <div className="min-h-0 divide-y divide-line-soft overflow-y-auto overscroll-contain">
            <QuickSettingsRows />
          </div>
        </PopoverContent>
      </Popover>
      {dialogOpen ? <SettingsDialog open={dialogOpen} onOpenChange={setDialogOpen} /> : null}
    </>
  );
}
