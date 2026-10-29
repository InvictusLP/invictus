'use client';

import { ArrowLeftRight, Bell, Droplets, Fuel, Network, Palette, Volume2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { SectionTitle } from '@/components/ui/panel';
import { Tabs, TabsContent, TabsRail, TabsRailTrigger } from '@/components/ui/tabs';
import { notices } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import { usePreferences } from '@/providers/preferences';
import {
  AlertSettings,
  ConfirmSetting,
  CurrencySetting,
  DeadlineSetting,
  DensitySetting,
  ExitSetting,
  GasLimitSetting,
  GasReserveSetting,
  LanguageSetting,
  MaxSwapLossSetting,
  MevSetting,
  NetworkSettings,
  PriceImpactSetting,
  PrioritySetting,
  SlippageSetting,
  SoundSettings,
  SoundSwitchSetting,
  SwapSlippageSetting,
  ThemeSetting,
  TickDriftSetting,
  WrapSetting,
  ZapAfterSetting,
  ZapAmountSetting,
  ZapBalanceSetting,
  ZapHoldSetting,
  ZapRangeSetting,
  ZapSizeSetting,
} from './settings-controls';

// The sections of FR-092 (owner, 2026-10-23), by what a user wants to decide, and Display for how the terminal looks on
// this device. Inside a section the settings stand in small groups, each named by what it governs. Who the user is and
// what belongs to them (username, sign-in, wallets, sessions) opens from the profile menu (owner, 2026-10-13; the
// username moved there from Settings, owner, 2026-10-24).
type Group = { label: string | null; settings: readonly (() => ReactNode)[] };
const SECTIONS = [
  {
    id: 'trading',
    label: 'Trading',
    icon: ArrowLeftRight,
    about: 'When a trade should go through, and when it should stop.',
    groups: [
      { label: 'Swaps', settings: [SwapSlippageSetting, MaxSwapLossSetting, PriceImpactSetting] },
      { label: 'Deposits and withdrawals', settings: [SlippageSetting, TickDriftSetting] },
      { label: 'Every transaction', settings: [DeadlineSetting, MevSetting, ConfirmSetting] },
    ],
  },
  {
    id: 'liquidity',
    label: 'Liquidity',
    icon: Droplets,
    about: 'Where a new position starts, how a zap behaves, and how you leave.',
    groups: [
      { label: 'New positions', settings: [ZapAmountSetting, ZapRangeSetting, ZapBalanceSetting] },
      { label: 'Quick zap', settings: [ZapSizeSetting, ZapHoldSetting, ZapAfterSetting] },
      { label: 'Closing', settings: [ExitSetting] },
    ],
  },
  {
    id: 'gas',
    label: 'Gas',
    icon: Fuel,
    about: 'How fast your transactions confirm, and the most they may cost.',
    groups: [{ label: null, settings: [PrioritySetting, GasLimitSetting, GasReserveSetting, WrapSetting] }],
  },
  {
    id: 'alerts',
    label: 'Alerts',
    icon: Bell,
    about: 'What Invictus tells you about. Delivered once you are signed in.',
    groups: [{ label: null, settings: [AlertSettings] }],
  },
  {
    id: 'sounds',
    label: 'Sounds',
    icon: Volume2,
    about: 'What you hear when a trade ends or an alert arrives, event by event.',
    groups: [
      { label: null, settings: [SoundSwitchSetting] },
      { label: 'By event', settings: [SoundSettings] },
    ],
  },
  {
    id: 'network',
    label: 'Network',
    icon: Network,
    about: 'Where addresses open and where your transactions are sent, chain by chain.',
    groups: [{ label: null, settings: [NetworkSettings] }],
  },
  {
    id: 'display',
    label: 'Display',
    icon: Palette,
    about: 'How the terminal looks and reads on this device.',
    groups: [{ label: null, settings: [ThemeSetting, CurrencySetting, DensitySetting, LanguageSetting] }],
  },
] as const satisfies readonly { id: string; label: string; icon: unknown; about: string; groups: readonly Group[] }[];
type SectionId = (typeof SECTIONS)[number]['id'];

/**
 * One section: its title after a short line of the brand red, as on the Rewards pages, what it is about, then its
 * settings as rows split by hairlines, with no card around them (owner, 2026-10-15: a dialog has no floating cards).
 */
function Section({ title, about, groups }: { title: string; about: string; groups: readonly Group[] }) {
  return (
    <div className="@container flex flex-col gap-2 px-2 py-6">
      <div className="flex flex-col gap-1.5 px-5 pb-2">
        <SectionTitle>{title}</SectionTitle>
        <p className="text-fg-soft">{about}</p>
      </div>
      {groups.map((group) => (
        <section key={group.label ?? title} aria-label={group.label ?? title} className="flex flex-col">
          {group.label ? <h3 className="px-5 pt-4 pb-2 font-medium text-fg-dim text-meta">{group.label}</h3> : null}
          <div className="flex flex-col divide-y divide-line-soft border-line-soft border-y">
            {group.settings.map((Setting) => (
              <Setting key={Setting.name} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/**
 * Every setting of the terminal, in one dialog (DESIGN.md 7, Settings dialog): a rail of eight sections on the left,
 * the settings of the chosen one on the right. A change applies at once and is kept in this browser, so the footer has
 * no "Save": it has "Done", and a way back to the settings a new browser starts with.
 */
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Settings"
        description="Every setting of the terminal, by section. A change applies at once."
        footer={
          <>
            <ResetSettingsButton />
            <DialogClose asChild>
              <Button size="lg" className="ml-auto">
                Done
              </Button>
            </DialogClose>
          </>
        }
      >
        <SettingsContent />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Reset to defaults puts back every setting at once, so it asks first (owner, 2026-10-24): the button turns into the
 * question in place, with Cancel beside the reset, as Sign out does in the drawer. Nothing is offered to undo it after.
 */
export function ResetSettingsButton() {
  const { reset } = usePreferences();
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <Button variant="chip" size="lg" onClick={() => setAsking(true)}>
        Reset to defaults
      </Button>
    );
  return (
    <div className="content-enter flex flex-wrap items-center gap-2">
      <span className="text-fg-soft text-meta">Reset every setting?</span>
      <Button variant="chip" size="lg" autoFocus onClick={() => setAsking(false)}>
        Cancel
      </Button>
      <Button
        variant="commit"
        size="lg"
        onClick={() => {
          reset();
          setAsking(false);
          notices.settingsReset();
        }}
      >
        Reset
      </Button>
    </div>
  );
}

/** The same preferences in either a desktop dialog or the mobile drawer, with a horizontal touch rail. */
export function SettingsContent({ compact = false }: { compact?: boolean }) {
  const [section, setSection] = useState<SectionId>('trading');
  return (
    <Tabs
      value={section}
      onValueChange={(next) => setSection(next as SectionId)}
      orientation={compact ? 'horizontal' : 'vertical'}
      className={cn('flex min-h-0 flex-1 flex-col', !compact && 'md:flex-row')}
    >
      <TabsRail compact={compact} aria-label="Sections of the settings">
        {SECTIONS.map((item) => (
          <TabsRailTrigger key={item.id} value={item.id}>
            <item.icon aria-hidden />
            {item.label}
          </TabsRailTrigger>
        ))}
      </TabsRail>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {SECTIONS.map((item) => (
          <TabsContent key={item.id} value={item.id}>
            <Section title={item.label} about={item.about} groups={item.groups} />
          </TabsContent>
        ))}
      </div>
    </Tabs>
  );
}
