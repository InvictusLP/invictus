'use client';

import { ChevronDown, Play } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { createContext, type ReactNode, useContext, useId, useState } from 'react';
import { Logo } from '@/components/identity/logo';
import { CHAINS, explorerOf, explorersOf } from '@/components/identity/registry';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { RadioList } from '@/components/ui/radio-list';
import { Segmented } from '@/components/ui/segmented';
import { RangeSlider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tooltip } from '@/components/ui/tooltip';
import { ZapPreview } from '@/components/ui/zap-button';
import { RangePresets } from '@/features/pool';
import { useRates } from '@/hooks';
import { cn } from '@/lib/cn';
import { shownValue } from '@/lib/measured';
import {
  CURRENCIES,
  DEADLINE_SECONDS,
  EXIT_ASSETS,
  LANGUAGES,
  MAX_GAS_USD,
  PRICE_IMPACT_PERCENTS,
  PRIORITIES,
  SLIPPAGE_PERCENTS,
  SWAP_LOSS_PERCENTS,
  THEMES,
  ZAP_AFTER,
  ZAP_MAX_USD,
  ZAP_SIZES,
  type ZapSize,
} from '@/lib/preference-values';
import { isGasLimit, isPriceImpact, isSlippage, isSwapLoss, isZapRange, RANGE_EDGE_LIMIT } from '@/lib/setting-values';
import { playSound, SOUND_EVENTS, SOUND_LABEL, SOUNDS, type SoundChoice, type SoundEvent } from '@/lib/sounds';
import { usePreferences } from '@/providers/preferences';
import { useNetworkStatus } from '../hooks/use-network-status';
import { pingLevel } from './status-bar';

// Every setting of the terminal, one component each, drawn the same in the quick settings of the top bar and in the
// settings dialog (DESIGN.md 7, Settings dialog). A setting is one row: on the left its name and a few words on what
// it does, on the right its control. Every control stands in one column of one width and is built from one part, a
// track 30px high with radius 8px and a faint fill, so the right edge of a section is a single straight line and a
// field, a choice and a list read as the same thing. In a narrow place, the quick settings or a phone, the control
// goes under the name at full width. Each setting applies at once and is kept in this browser.

type ChainId = (typeof CHAINS)[number]['id'];

/**
 * Whether the settings are drawn in the quick settings of the top bar (owner, 2026-10-23: tidy): each a small name over
 * its control at the panel's full width, with no hint, which the settings dialog keeps.
 */
const Quick = createContext(false);

/** The quick settings of the top bar: the two slippages, the speed and the ready price ranges, one line each. */
export function QuickSettingsRows() {
  return (
    <Quick.Provider value>
      <SlippageSetting />
      <SwapSlippageSetting />
      <PrioritySetting />
      <ZapRangeSetting />
    </Quick.Provider>
  );
}

/** The name of a setting and, under it, what it does; in the quick settings, the name alone. */
function Heading({ title, hint, htmlFor }: { title: string; hint: string; htmlFor?: string }) {
  const quick = useContext(Quick);
  const name = quick
    ? 'shrink-0 whitespace-nowrap font-medium text-fg-soft text-meta'
    : 'shrink-0 whitespace-nowrap font-medium text-white';
  return (
    // The hint goes under the name and wraps, so a narrow panel (the phone's menu) never cuts it.
    <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={name}>
          {title}
        </label>
      ) : (
        <span className={name}>{title}</span>
      )}
      {quick ? <span className="sr-only">{hint}</span> : <span className="text-fg-soft text-meta">{hint}</span>}
    </div>
  );
}

type RowProps = {
  title: string;
  hint: string;
  htmlFor?: string;
  /** The control is taller than one line: the name stays at its top instead of its middle. */
  tall?: boolean;
  children: ReactNode;
};

/** One setting: its heading, and its control in the column every control shares. */
function Row({ title, hint, htmlFor, tall = false, children }: RowProps) {
  const quick = useContext(Quick);
  if (quick)
    return (
      <div className="flex flex-col gap-2 px-4 py-3">
        <Heading title={title} hint={hint} {...(htmlFor ? { htmlFor } : {})} />
        <div className="flex flex-col gap-1.5">{children}</div>
      </div>
    );
  return (
    <div
      className={cn(
        'flex flex-col gap-2 px-5 py-4 transition-colors duration-200 ease-ui hover:bg-fill-1 @md:flex-row @md:justify-between @md:gap-10',
        tall ? '@md:items-start' : '@md:items-center',
      )}
    >
      <Heading title={title} hint={hint} {...(htmlFor ? { htmlFor } : {})} />
      <div className="flex flex-col gap-1.5 @md:w-80 @md:shrink-0">{children}</div>
    </div>
  );
}

/** A setting that is on or off. The switch stands at the right edge of the control column. */
function Toggle({
  title,
  hint,
  checked,
  onChange,
}: {
  title: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-10 px-5 py-4 transition-colors duration-200 ease-ui hover:bg-fill-1">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="font-medium text-white">
          {title}
        </label>
        <span className="text-fg-soft text-meta">{hint}</span>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** A setting with a few values, as a segmented control at the full width of the column. */
function Choices<T extends string>({
  title,
  hint,
  value,
  onChange,
  options,
  disabled = false,
}: {
  title: string;
  hint: string;
  value: T;
  onChange: (next: T) => void;
  options: readonly { value: T; label: ReactNode }[];
  disabled?: boolean;
}) {
  return (
    <Row title={title} hint={hint}>
      <Segmented
        stretch
        aria-label={title}
        value={value}
        onValueChange={onChange}
        options={options}
        disabled={disabled}
      />
    </Row>
  );
}

/** The track a typed value stands in: the same height, radius and fill as a segmented control. */
const track = (state: 'idle' | 'invalid') =>
  cn(
    'num flex h-8.5 w-full cursor-text items-center gap-1 rounded-frame bg-well px-3 font-medium text-meta text-white inset-ring transition duration-200 ease-ui focus-within:inset-ring-ring hover:inset-ring-line-hover',
    state === 'invalid' ? 'inset-ring-neg' : 'inset-ring-line',
  );

type Custom = {
  /** Written before or after the number: `$` before, `%` after. */
  prefix?: string;
  suffix?: string;
  /** Whether what is typed is a value that can be kept. */
  valid: (text: string) => boolean;
  /** What may be typed, said when it is not valid: "0.01 to 50". */
  range: string;
};

/**
 * A setting with a few ready values and "Custom". The field for the user's own value appears under the control only
 * once "Custom" is chosen (owner, 2026-10-15: lighter panels; a field that mirrored the ready value said it twice).
 * What is typed becomes the setting only while it is a value that can be kept, and the line under the field says so
 * when it is not.
 */
function PresetChoices({
  title,
  hint,
  value,
  onChange,
  presets,
  custom,
}: {
  title: string;
  hint: string;
  value: string;
  onChange: (next: string) => void;
  presets: readonly { value: string; label: string }[];
  custom: Custom;
}) {
  const id = useId();
  const isPreset = presets.some((preset) => preset.value === value);
  const [open, setOpen] = useState(!isPreset);
  const [draft, setDraft] = useState(value);
  const invalid = open && draft !== '' && !custom.valid(draft);
  return (
    <Row title={title} hint={hint} tall>
      <Segmented
        stretch
        aria-label={title}
        value={open ? 'custom' : value}
        onValueChange={(next) => {
          setOpen(next === 'custom');
          if (next !== 'custom') onChange(next);
          // The field starts from the value in use, so "Custom" alone changes nothing.
          else setDraft(custom.valid(value) ? value : '');
        }}
        options={[...presets, { value: 'custom', label: 'Custom' }]}
      />
      {open ? (
        <label htmlFor={id} className={track(invalid ? 'invalid' : 'idle')}>
          {custom.prefix ? (
            <span aria-hidden className="text-fg-soft">
              {custom.prefix}
            </span>
          ) : null}
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            maxLength={8}
            aria-label={`${title}, your own value`}
            aria-invalid={invalid}
            aria-describedby={`${id}-note`}
            className="num w-full min-w-0 bg-transparent outline-none focus-visible:outline-none"
            value={draft}
            onChange={(event) => {
              // What cannot be part of a number never reaches the field; whether the number is allowed comes after.
              const next = event.target.value.replace(/[^\d.]/g, '').slice(0, 8);
              setDraft(next);
              if (custom.valid(next)) onChange(next);
            }}
          />
          {custom.suffix ? (
            <span aria-hidden className="text-fg-soft">
              {custom.suffix}
            </span>
          ) : null}
        </label>
      ) : null}
      {invalid ? (
        <p id={`${id}-note`} className="text-meta text-neg">
          Not saved. Enter a value from {custom.range}.
        </p>
      ) : (
        <span id={`${id}-note`} className="sr-only">
          From {custom.range}.
        </span>
      )}
    </Row>
  );
}

export function SlippageSetting() {
  const { slippagePercent, set } = usePreferences();
  return (
    <PresetChoices
      title="Slippage"
      hint="For deposits, zaps and withdrawals. Auto follows the token"
      value={slippagePercent}
      onChange={(next) => set({ slippagePercent: next })}
      presets={SLIPPAGE_PERCENTS.map((percent) => ({
        value: percent,
        label: percent === 'auto' ? 'Auto' : `${percent}%`,
      }))}
      custom={{ suffix: '%', valid: isSlippage, range: '0.01 to 50' }}
    />
  );
}

/** A swap's own slippage (FR-092), `auto` by the token's category (ADR-0189). */
export function SwapSlippageSetting() {
  const { swapSlippagePercent, set } = usePreferences();
  return (
    <PresetChoices
      title="Swap slippage"
      hint="For swaps. Auto follows the token, from 0.1% to 3%"
      value={swapSlippagePercent}
      onChange={(next) => set({ swapSlippagePercent: next })}
      presets={SLIPPAGE_PERCENTS.map((percent) => ({
        value: percent,
        label: percent === 'auto' ? 'Auto' : `${percent}%`,
      }))}
      custom={{ suffix: '%', valid: isSlippage, range: '0.01 to 50' }}
    />
  );
}

/** How much a swap may give up when its best route fails and the next ones are tried (ADR-0189). */
export function MaxSwapLossSetting() {
  const { maxSwapLossPercent, set } = usePreferences();
  return (
    <PresetChoices
      title="Max swap loss"
      hint="The most a fallback route may give up against the best"
      value={maxSwapLossPercent}
      onChange={(next) => set({ maxSwapLossPercent: next })}
      presets={SWAP_LOSS_PERCENTS.map((percent) => ({ value: percent, label: `${percent}%` }))}
      custom={{ suffix: '%', valid: isSwapLoss, range: '0.01 to 10' }}
    />
  );
}

/** Whether a deposit stops when the price leaves the tick it was quoted at (FR-092). */
export function TickDriftSetting() {
  const { abortOnTickDrift, set } = usePreferences();
  return (
    <Toggle
      title="Abort on tick drift"
      hint="Stop a deposit if the price leaves its tick before it lands"
      checked={abortOnTickDrift}
      onChange={(next) => set({ abortOnTickDrift: next })}
    />
  );
}

export function PriceImpactSetting() {
  const { priceImpactPercent, set } = usePreferences();
  return (
    <PresetChoices
      title="Price impact limit"
      hint="Stop a trade that would move the price more than this"
      value={priceImpactPercent}
      onChange={(next) => set({ priceImpactPercent: next })}
      presets={PRICE_IMPACT_PERCENTS.map((percent) => ({ value: percent, label: `${percent}%` }))}
      custom={{ suffix: '%', valid: isPriceImpact, range: '0.01 to 50' }}
    />
  );
}

export function DeadlineSetting() {
  const { deadlineSeconds, set } = usePreferences();
  return (
    <Choices
      title="Time limit"
      hint="Drop a transaction that is not confirmed in time"
      value={deadlineSeconds}
      onChange={(next) => set({ deadlineSeconds: next })}
      options={DEADLINE_SECONDS.map((seconds) => ({ value: seconds, label: `${seconds}s` }))}
    />
  );
}

/** Whether a zap is held before it goes, so a slip in a dense list starts nothing; off, one press zaps at once. */
export function ZapHoldSetting() {
  const { zapHold, set } = usePreferences();
  return (
    <Toggle
      title="Hold to zap"
      hint="Hold the button a moment, so a stray tap starts nothing"
      checked={zapHold}
      onChange={(next) => set({ zapHold: next })}
    />
  );
}

const ZAP_AFTER_LABEL = { nothing: 'Nothing', open: 'Open', 'new-tab': 'New tab' } as const;

/**
 * What a zap from a list does once pressed (owner, 2026-10-15, "Click Zap Behavior"): stay, open the pool, or open it
 * in a new tab. One setting, shown in quick settings and in the settings dialog, so the two always agree.
 */
export function ZapAfterSetting() {
  const { zapAfter, set } = usePreferences();
  return (
    <Choices
      title="After a zap"
      hint="Stay on the list, open the pool, or open it in a new tab"
      value={zapAfter}
      onChange={(next) => set({ zapAfter: next })}
      options={ZAP_AFTER.map((value) => ({ value, label: ZAP_AFTER_LABEL[value] }))}
    />
  );
}

export function MevSetting() {
  const { mevProtection, set } = usePreferences();
  return (
    <Toggle
      title="MEV protection"
      hint="Send privately, out of reach of bots that trade ahead of you"
      checked={mevProtection}
      onChange={(next) => set({ mevProtection: next })}
    />
  );
}

export function ConfirmSetting() {
  const { confirmTransactions, set } = usePreferences();
  return (
    <Toggle
      title="Review before sending"
      hint="A last look at each workstation action. Quick zap skips it"
      checked={confirmTransactions}
      onChange={(next) => set({ confirmTransactions: next })}
    />
  );
}

/** The amount a zap starts with, in whole US dollars. Emptied, it reads 0. */
export function ZapAmountSetting() {
  const { zapUsd, set } = usePreferences();
  const id = useId();
  return (
    <Row title="Zap amount" hint="How much one zap deposits" htmlFor={id}>
      <label htmlFor={id} className={track('idle')}>
        <span aria-hidden className="text-fg-soft">
          $
        </span>
        <input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          className="num w-full min-w-0 bg-transparent outline-none focus-visible:outline-none"
          value={String(zapUsd)}
          onChange={(event) =>
            set({ zapUsd: Math.min(Number(event.target.value.replace(/\D/g, '').slice(0, 8)), ZAP_MAX_USD) })
          }
        />
      </label>
    </Row>
  );
}

const signed = (percent: number) => `${percent > 0 ? '+' : percent < 0 ? '−' : ''}${Math.abs(percent)}%`;

/**
 * Where a zap places its liquidity: one of the five ready ranges, which the sliders icon changes (owner, 2026-10-22,
 * the same row as the deposit panel). Under it a picture of the range: its two edges in figures, and a line from -100
 * to +100 percent of the price with a mark at the price.
 */
export function ZapRangeSetting() {
  const { zapRangeLow: low, zapRangeHigh: high, set } = usePreferences();
  const pick = (nextLow: number, nextHigh: number) => {
    const edges = { zapRangeLow: String(nextLow), zapRangeHigh: String(nextHigh) };
    if (isZapRange(edges.zapRangeLow, edges.zapRangeHigh)) set(edges);
  };

  const quick = useContext(Quick);
  return (
    <Row title="Price range" hint="Where a new position sits around the price" tall>
      <RangePresets value={{ low: Number(low), high: Number(high) }} onPick={pick} />
      {/* The edges in full, which the quick settings leave to the settings dialog. */}
      <div
        hidden={quick}
        className="flex flex-col gap-1.5 rounded-frame bg-well px-3 pt-2.5 pb-2 inset-ring inset-ring-line"
      >
        <div className="num flex items-baseline justify-between font-medium text-meta">
          <span className="flex items-baseline gap-1.5">
            <span className="text-caps text-fg-dim uppercase tracking-wider">Min</span>
            <span className="text-white">{signed(Number(low))}</span>
          </span>
          <span className="flex items-baseline gap-1.5">
            <span className="text-caps text-fg-dim uppercase tracking-wider">Max</span>
            <span className="text-white">{signed(Number(high))}</span>
          </span>
        </div>
        <RangeSlider
          value={[Number(low), Number(high)]}
          min={-RANGE_EDGE_LIMIT}
          max={RANGE_EDGE_LIMIT}
          step={1}
          readOnly
          labels={['Lower edge, in percent from the price', 'Upper edge, in percent from the price']}
        />
        <div aria-hidden className="num grid grid-cols-3 text-caps text-fg-dim">
          <span>−{RANGE_EDGE_LIMIT}%</span>
          <span className="text-center">Price</span>
          <span className="text-right">+{RANGE_EDGE_LIMIT}%</span>
        </div>
      </div>
    </Row>
  );
}

export function ZapBalanceSetting() {
  const { zapAutoBalance, set } = usePreferences();
  return (
    <Toggle
      title="Balance my deposit"
      hint="Swap to the mix of tokens the pool needs"
      checked={zapAutoBalance}
      onChange={(next) => set({ zapAutoBalance: next })}
    />
  );
}

const EXIT_LABEL = { auto: 'Both', native: 'Native', stable: 'Stablecoin' } as const;

export function ExitSetting() {
  const { exitAsset, set } = usePreferences();
  return (
    <Choices
      title="Withdraw as"
      hint="What you receive when you close"
      value={exitAsset}
      onChange={(next) => set({ exitAsset: next })}
      options={EXIT_ASSETS.map((value) => ({ value, label: EXIT_LABEL[value] }))}
    />
  );
}

const PRIORITY_LABEL = { standard: 'Standard', priority: 'Fast', turbo: 'Turbo' } as const;

export function PrioritySetting() {
  const { priority, set } = usePreferences();
  return (
    <Choices
      title="Speed"
      hint="Pay more to confirm sooner"
      value={priority}
      onChange={(next) => set({ priority: next })}
      options={PRIORITIES.map((value) => ({ value, label: PRIORITY_LABEL[value] }))}
    />
  );
}

export function GasLimitSetting() {
  const { maxGasUsd, set } = usePreferences();
  return (
    <PresetChoices
      title="Fee limit"
      hint="Never pay more than this per transaction"
      value={maxGasUsd}
      onChange={(next) => set({ maxGasUsd: next })}
      presets={MAX_GAS_USD.map((value) => ({ value: value as string, label: value === 'off' ? 'None' : `$${value}` }))}
      custom={{ prefix: '$', valid: isGasLimit, range: '0.01 to 1,000' }}
    />
  );
}

export function GasReserveSetting() {
  const { gasReserve, set } = usePreferences();
  return (
    <Toggle
      title="Gas reserve"
      hint="Always keep enough to pay for your next transaction"
      checked={gasReserve}
      onChange={(next) => set({ gasReserve: next })}
    />
  );
}

export function WrapSetting() {
  const { autoWrapNative, set } = usePreferences();
  return (
    <Toggle
      title="Wrap automatically"
      hint="Convert ETH, SOL or BNB when a pool needs the wrapped token"
      checked={autoWrapNative}
      onChange={(next) => set({ autoWrapNative: next })}
    />
  );
}

// The alerts a user can turn on here are the ones about their own positions and transactions (F30 in
// docs/features.md). A price or pool alert is set where the price or the pool is.
const ALERTS = [
  { key: 'alertOutOfRange', title: 'Out of range', hint: 'When a position stops earning fees' },
  { key: 'alertNearEdge', title: 'Near the edge', hint: 'Before a position goes out of range' },
  { key: 'alertFeesReady', title: 'Fees ready', hint: 'When there are fees worth collecting' },
  { key: 'alertTransactions', title: 'Transactions', hint: 'When a transaction confirms or fails' },
] as const;

const SOUND_EVENT = {
  'trade-success': { title: 'Trade confirmed', hint: 'A swap, a zap or an order that went through' },
  'trade-failed': { title: 'Trade failed', hint: 'A transaction that failed or was dropped' },
  'out-of-range': { title: 'Out of range', hint: 'A position that stopped earning fees' },
  'near-edge': { title: 'Near the edge', hint: 'A position about to leave its range' },
  'fees-ready': { title: 'Fees ready', hint: 'Fees worth collecting' },
} as const satisfies Record<SoundEvent, { title: string; hint: string }>;

/**
 * The sound of one kind of event (owner, 2026-10-23): a menu of the sounds there are, or none, and a button that plays
 * the one chosen. Choosing a sound plays it too, so it is heard before it is kept.
 */
function SoundRow({ event }: { event: SoundEvent }) {
  const { alertSounds, set } = usePreferences();
  const value = alertSounds[event];
  const { title, hint } = SOUND_EVENT[event];
  const choose = (next: SoundChoice) => {
    set({ alertSounds: { ...alertSounds, [event]: next } });
    if (next !== 'off') playSound(next);
  };
  return (
    <Row title={title} hint={hint}>
      <div className="flex items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`${title} sound: ${value === 'off' ? 'none' : SOUND_LABEL[value]}`}
              className={cn(track('idle'), 'cursor-pointer justify-between font-sans')}
            >
              <span className={value === 'off' ? 'text-fg-dim' : 'text-white'}>
                {value === 'off' ? 'None' : SOUND_LABEL[value]}
              </span>
              <ChevronDown aria-hidden className="size-4 text-fg-soft" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-(--radix-dropdown-menu-trigger-width)">
            <DropdownMenuRadioGroup value={value} onValueChange={(next) => choose(next as SoundChoice)}>
              {SOUNDS.map((sound) => (
                <DropdownMenuRadioItem key={sound} value={sound} onSelect={(item) => item.preventDefault()}>
                  {SOUND_LABEL[sound]}
                </DropdownMenuRadioItem>
              ))}
              <DropdownMenuRadioItem value="off">None</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip content="Play">
          <button
            type="button"
            aria-label={`Play the ${title.toLowerCase()} sound`}
            disabled={value === 'off'}
            onClick={() => value !== 'off' && playSound(value)}
            className="flex size-8.5 shrink-0 items-center justify-center rounded-frame bg-well text-fg-soft inset-ring inset-ring-line transition duration-200 ease-ui hover:text-white hover:inset-ring-line-hover disabled:opacity-40"
          >
            <Play aria-hidden className="size-3.5 fill-current" />
          </button>
        </Tooltip>
      </div>
    </Row>
  );
}

export function AlertSettings() {
  const preferences = usePreferences();
  return (
    <>
      {ALERTS.map((alert) => (
        <Toggle
          key={alert.key}
          title={alert.title}
          hint={alert.hint}
          checked={preferences[alert.key]}
          onChange={(next) => preferences.set({ [alert.key]: next })}
        />
      ))}
    </>
  );
}

/** The master switch of the sounds: off, no event plays one, whatever it is set to. */
export function SoundSwitchSetting() {
  const { alertSound, set } = usePreferences();
  return (
    <Toggle
      title="Play sounds"
      hint="A short sound when a trade ends or an alert arrives"
      checked={alertSound}
      onChange={(next) => set({ alertSound: next })}
    />
  );
}

/**
 * The sound of each kind of event (owner, 2026-10-23: a section of its own in the settings). The rows stay in sight
 * while sounds are off, dimmed, so what each event would play can still be seen and chosen.
 */
export function SoundSettings() {
  const { alertSound } = usePreferences();
  return (
    <div className={cn('flex flex-col divide-y divide-line-soft', !alertSound && 'opacity-55')}>
      {SOUND_EVENTS.map((event) => (
        <SoundRow key={event} event={event} />
      ))}
    </div>
  );
}

const LEVEL_DOT = { good: 'bg-pos', fair: 'bg-caution', poor: 'bg-neg' } as const;

/** A provider's last measured answer time, with a dot in the colour of how good it is. */
function Latency({ ms }: { ms: number }) {
  return (
    <span className="num flex shrink-0 items-center gap-1.5 text-fg-soft text-meta">
      <span aria-hidden className={cn('size-1.5 animate-live rounded-full', LEVEL_DOT[pingLevel(ms)])} />
      {ms} ms
    </span>
  );
}

/**
 * The RPC providers a chain's transactions can be sent through (owner, 2026-10-23): on an EVM chain dRPC or Alchemy,
 * with QuickNode shown but not open yet; on Solana Triton or Helius. The first open one of a family is the default, as
 * the RPC rules have it (Alchemy for EVM writes, Triton first on Solana). Your own endpoint comes with FR-094 (1.1).
 */
const RPC_CHOICES = {
  evm: [
    { id: 'alchemy', name: 'Alchemy', soon: false },
    { id: 'drpc', name: 'dRPC', soon: false },
    { id: 'quicknode', name: 'QuickNode', soon: true },
  ],
  solana: [
    { id: 'triton', name: 'Triton', soon: false },
    { id: 'helius', name: 'Helius', soon: false },
  ],
} as const;

/** The RPC provider transactions of one chain are sent through, each with the answer time the API measured. */
function RpcChoice({ chainId, chainName, caip2 }: { chainId: ChainId; chainName: string; caip2: string }) {
  const { rpc, set } = usePreferences();
  const status = useNetworkStatus();
  const choices = RPC_CHOICES[caip2.startsWith('solana:') ? 'solana' : 'evm'];
  const measured = status.data?.chains.find((entry) => entry.chain === caip2)?.rpcs ?? [];
  const latencyOf = (id: string) => {
    const latency = measured.find((provider) => provider.id === id)?.latencyMs;
    return shownValue(latency);
  };
  const open = choices.filter((choice) => !choice.soon);
  const stored = rpc[chainId];
  // A provider that is not offered (an earlier choice, or "auto") falls back to the family's default.
  const chosen = open.find((choice) => choice.id === stored)?.id ?? open[0]?.id ?? 'alchemy';
  return (
    <Row title="RPC" hint={`Where your transactions on ${chainName} are sent`} tall>
      <RadioList
        aria-label={`RPC provider for ${chainName}`}
        value={chosen}
        onValueChange={(next) => set({ rpc: { ...rpc, [chainId]: next } })}
        options={choices.map((choice) => {
          const ms = latencyOf(choice.id);
          return {
            value: choice.id,
            label: choice.name,
            disabled: choice.soon,
            aside: choice.soon ? (
              <span className="text-fg-dim text-meta">Soon</span>
            ) : ms === null ? null : (
              <Latency ms={ms} />
            ),
          };
        })}
      />
    </Row>
  );
}

/** The block explorer and the RPC of each chain, one chain at a time. */
/** The site of an explorer's page, without `www.`: `solscan.io`. */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export function NetworkSettings() {
  const { explorers, set } = usePreferences();
  const [chainId, setChainId] = useState<ChainId>(CHAINS[0].id);
  const chain = CHAINS.find((item) => item.id === chainId) ?? CHAINS[0];
  const choices = explorersOf(chainId);
  const explorer = explorerOf(chainId, explorers[chainId]);
  return (
    <>
      <Choices
        title="Chain"
        hint={`Showing the settings of ${chain.name}`}
        value={chainId}
        onChange={setChainId}
        options={CHAINS.map((item) => ({
          value: item.id,
          label: (
            <Tooltip content={item.name}>
              <span className="inline-flex">
                <Logo name={item.name} src={item.logo} shape="square" size={16} />
              </span>
            </Tooltip>
          ),
        }))}
      />
      {explorer ? (
        // A list like the RPC's (owner, 2026-10-23): each explorer by its name in words, its address beside it.
        <Row title="Block explorer" hint={`Where addresses and transactions on ${chain.name} open`} tall>
          <RadioList
            aria-label={`Block explorer for ${chain.name}`}
            value={explorer.id}
            onValueChange={(next) => set({ explorers: { ...explorers, [chainId]: next } })}
            options={choices.map((choice) => ({
              value: choice.id,
              label: choice.name,
              aside: <span className="num text-fg-dim text-meta">{hostOf(choice.address('0x'))}</span>,
            }))}
          />
        </Row>
      ) : null}
      {/* A field per chain: another chain is another draft. */}
      <RpcChoice key={chainId} chainId={chainId} chainName={chain.name} caip2={chain.caip2} />
    </>
  );
}

const THEME_LABEL = {
  crimson: 'Crimson',
  mint: 'Mint',
  ice: 'Ice',
  lime: 'Lime',
  cobalt: 'Cobalt',
  rose: 'Rose',
  gold: 'Gold',
  slate: 'Slate',
} as const;
// A class per theme, written out so the stylesheet keeps each of them.
const THEME_SWATCH = {
  crimson: 'swatch-crimson',
  mint: 'swatch-mint',
  ice: 'swatch-ice',
  lime: 'swatch-lime',
  cobalt: 'swatch-cobalt',
  rose: 'swatch-rose',
  gold: 'swatch-gold',
  slate: 'swatch-slate',
} as const;

/**
 * The theme, chosen by its palette: a chip of the theme's surface and accent, with its name under it. The palettes
 * have neutral names. Only `crimson` has its colours written so far; choosing another keeps the choice, and the
 * terminal takes its colours when they are written (`app/themes.css`).
 */
export function ThemeSetting() {
  const { theme, set } = usePreferences();
  return (
    <Row title="Theme" hint="The panels and the accent of the whole terminal" tall>
      {/* A track of two rows of palettes: the chosen one is the lighter fill, as in a segmented control. */}
      <RadioGroup.Root
        aria-label="Theme"
        value={theme}
        onValueChange={(next) => set({ theme: next as typeof theme })}
        className="grid grid-cols-4 gap-0.5 rounded-control bg-fill-2 p-0.5"
      >
        {THEMES.map((name) => (
          <RadioGroup.Item
            key={name}
            value={name}
            className="flex flex-col gap-1.5 rounded-seg p-1.5 text-left font-medium text-fg-dim text-meta transition-colors duration-200 ease-ui hover:text-white data-[state=checked]:bg-fill-5 data-[state=checked]:text-white"
          >
            <span aria-hidden className={cn('h-7 w-full rounded-tag', THEME_SWATCH[name])} />
            {THEME_LABEL[name]}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </Row>
  );
}

const ZAP_SIZE_LABEL = { small: 'Small', medium: 'Medium', large: 'Large', ultra: 'Ultra' } as const;
/**
 * How large the zap button of a pool row is: four cards, each with the button as it stands in a pool row (owner,
 * 2026-10-24, back from one row of choices); pointed at, a preview opens as the button does.
 */
export function ZapSizeSetting() {
  const { zapSize, zapUsd, set } = usePreferences();
  return (
    <Row title="Zap button" hint="Its size in pool lists. Large shows the amount; Ultra fills the column" tall>
      <RadioGroup.Root
        aria-label="Zap button"
        value={zapSize}
        onValueChange={(next) => set({ zapSize: next as ZapSize })}
        className="grid grid-cols-4 gap-1.5"
      >
        {ZAP_SIZES.map((size) => (
          <RadioGroup.Item
            key={size}
            value={size}
            className="flex flex-col items-center gap-2 overflow-hidden rounded-control bg-fill-1 px-1 pt-3 pb-2 font-medium text-fg-dim text-meta inset-ring inset-ring-line transition duration-200 ease-ui hover:text-white hover:inset-ring-line-hover data-[state=checked]:bg-fill-3 data-[state=checked]:text-white data-[state=checked]:inset-ring-white/60"
          >
            {/* The button itself, drawn and not pressable: a preview inside a choice, all four at four fifths of their
                size so the large pill and its amount fit a quarter of the column. */}
            <span className="flex h-9 w-full scale-80 items-center justify-center">
              <ZapPreview size={size} amountUsd={zapUsd} />
            </span>
            {ZAP_SIZE_LABEL[size]}
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </Row>
  );
}

export function DensitySetting() {
  const { density, set } = usePreferences();
  return (
    <Choices
      title="Density"
      hint="How many rows a list fits on one screen"
      value={density}
      onChange={(next) => set({ density: next })}
      options={[
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'compact', label: 'Compact' },
      ]}
    />
  );
}

/** The currency of the portfolio and its share cards, converted from US dollars at the API's rates. */
export function CurrencySetting() {
  const { currency, set } = usePreferences();
  // The rate source asks to be named wherever its rates are shown.
  const source = useRates(currency !== 'usd').data?.source;
  return (
    <Choices
      title="Currency"
      hint={`Your portfolio and its share cards. Other values stay in US dollars${source ? `. Rates: ${source.name}, ${source.publishedOn}` : ''}`}
      value={currency}
      onChange={(next) => set({ currency: next })}
      options={CURRENCIES.map((value) => ({ value, label: value.toUpperCase() }))}
    />
  );
}

const LANGUAGE_LABEL = { en: 'English', id: 'Indonesia' } as const;

/** Shown and locked to English (owner, 2026-10-24: translations are the last item of the roadmap). */
export function LanguageSetting() {
  return (
    <Choices
      title="Language"
      hint="English only for now. Translations come later"
      value="en"
      onChange={() => {}}
      options={LANGUAGES.map((value) => ({ value, label: LANGUAGE_LABEL[value] }))}
      disabled
    />
  );
}
