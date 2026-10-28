'use client';

import { PANEL } from '@/components/ui/panel';
import { cn } from '@/lib/cn';
import { PageBody } from './frame';
import { ResetSettingsButton, SettingsContent } from './settings-dialog';

/**
 * Every setting on a page of its own (owner, 2026-10-24: no screen left unbuilt), the same sections and rows as the
 * settings dialog and the phone's menu, so the three never differ. A change applies at once; the foot offers the
 * settings a new browser starts with.
 */
export function SettingsPage() {
  return (
    <PageBody className="items-center p-4 lg:p-6">
      <div className={cn(PANEL, 'flex min-h-0 w-full max-w-5xl flex-1 flex-col overflow-hidden')}>
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-line border-b px-5">
          <h1 className="font-semibold text-white">Settings</h1>
          <ResetSettingsButton />
        </header>
        <SettingsContent />
      </div>
    </PageBody>
  );
}
