'use client';

import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ToggleGroup } from 'radix-ui';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverHeader, PopoverTrigger } from '@/components/ui/popover';
import { TINT } from '@/components/ui/segmented';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/cn';
import { DEFAULT_RANGE_PRESETS, type RangePreset } from '@/lib/preference-values';
import { isZapRange } from '@/lib/setting-values';
import { usePreferences } from '@/providers/preferences';

const sign = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '');

/** A preset as a chip says it: `−50%` below the price, `+50%` above it, `±10%` around it, else both edges. */
export const presetLabel = ({ low, high }: RangePreset) => {
  const below = Number(low);
  const above = Number(high);
  if (above === 0) return `${sign(below)}${Math.abs(below)}%`;
  if (below === 0) return `+${above}%`;
  if (below === -above) return `±${above}%`;
  return `${sign(below)}${Math.abs(below)}/+${above}%`;
};

/**
 * The five ready ranges (owner, 2026-10-22): one press makes a preset the price range of the settings, and the
 * sliders icon, the one of the pool filters, opens the five to change. The deposit panel, quick settings and the
 * settings dialog show this same row, so a preset changed in one is changed in all.
 */
export function RangePresets({
  value,
  onPick,
}: {
  /** The range now set, to light its preset; null when the range is one moved by hand. */
  value: { low: number; high: number } | null;
  onPick: (low: number, high: number) => void;
}) {
  const { rangePresets } = usePreferences();
  const lit = value
    ? rangePresets.findIndex((preset) => Number(preset.low) === value.low && Number(preset.high) === value.high)
    : -1;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <ToggleGroup.Root
        type="single"
        aria-label="Range presets"
        value={lit >= 0 ? String(lit) : ''}
        onValueChange={(next) => {
          const preset = next === '' ? undefined : rangePresets[Number(next)];
          if (preset) onPick(Number(preset.low), Number(preset.high));
        }}
        className="scroll-quiet flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-frame bg-well p-1 inset-ring inset-ring-line"
      >
        {rangePresets.map((preset, index) => (
          <ToggleGroup.Item
            // The five places are fixed; what each holds is the user's.
            // biome-ignore lint/suspicious/noArrayIndexKey: a preset is known by its place
            key={index}
            value={String(index)}
            className={cn(
              'num inline-flex h-6.5 min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-seg px-1.5 font-medium text-fg-dim text-meta transition-colors duration-200 ease-ui hover:text-fg data-[state=on]:font-semibold data-[state=on]:text-white',
              TINT.neutral,
            )}
          >
            {presetLabel(preset)}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
      <PresetsEditor />
    </div>
  );
}

/** The five presets to change, each two edges in percent from the price; a range a zap cannot hold is not kept. */
function PresetsEditor() {
  const { rangePresets, zapRangeLow, zapRangeHigh, set } = usePreferences();
  // What is typed, kept while it is not yet a range, so a half-typed edge is not thrown away.
  const [draft, setDraft] = useState<RangePreset[] | null>(null);
  const rows = draft ?? rangePresets;
  const change = (index: number, edge: keyof RangePreset, text: string) => {
    const next = rows.map((preset, at) => (at === index ? { ...preset, [edge]: text } : preset));
    setDraft(next);
    const edited = next[index];
    const before = rangePresets[index];
    if (!edited || !before || !isZapRange(edited.low, edited.high)) return;
    const kept = rangePresets.map((preset, at) => (at === index ? edited : preset));
    // The preset in use moves the price range with it, so the lit preset stays lit.
    const inUse = before.low === zapRangeLow && before.high === zapRangeHigh;
    set({ rangePresets: kept, ...(inUse ? { zapRangeLow: edited.low, zapRangeHigh: edited.high } : {}) });
  };
  const reset = () => {
    setDraft(null);
    set({ rangePresets: DEFAULT_RANGE_PRESETS });
  };

  return (
    <Popover onOpenChange={(open) => !open && setDraft(null)}>
      <Tooltip content="Edit range presets">
        <PopoverTrigger asChild>
          <Button variant="icon" size="icon" aria-label="Edit range presets" className="size-8 shrink-0">
            <SlidersHorizontal aria-hidden />
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent className="w-80">
        <PopoverHeader>
          Range presets
          <Button variant="ghost" size="sm" onClick={reset}>
            <RotateCcw aria-hidden className="size-3.5" />
            Reset
          </Button>
        </PopoverHeader>
        <div className="flex flex-col gap-2 overflow-y-auto p-4">
          <p className="text-fg-dim text-meta">
            Each edge in percent from the price. The lower edge is 0 or below, the upper edge 0 or above.
          </p>
          <div aria-hidden className="flex gap-2 text-caps text-fg-dim uppercase">
            <span className="w-12 shrink-0">Chip</span>
            <span className="flex-1">Min %</span>
            <span className="flex-1">Max %</span>
          </div>
          {rows.map((preset, index) => {
            const valid = isZapRange(preset.low, preset.high);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a preset is known by its place
              <div key={index} className="flex items-center gap-2">
                <span className="num w-12 shrink-0 truncate text-fg-soft text-meta">
                  {valid ? presetLabel(preset) : '—'}
                </span>
                {(['low', 'high'] as const).map((edge) => (
                  <input
                    key={edge}
                    inputMode="decimal"
                    autoComplete="off"
                    aria-label={`Preset ${index + 1}, ${edge === 'low' ? 'lower' : 'upper'} edge in percent`}
                    aria-invalid={!valid}
                    value={preset[edge]}
                    onChange={(event) =>
                      change(
                        index,
                        edge,
                        event.target.value
                          .replace(/[^\d.-]/g, '')
                          .replace(/(?!^)-/g, '')
                          .slice(0, 6),
                      )
                    }
                    className={cn(
                      'num h-8 w-full min-w-0 flex-1 rounded-control bg-fill-1 px-2.5 text-white outline-none inset-ring transition-colors duration-200 ease-ui focus:inset-ring-ring',
                      valid ? 'inset-ring-edge' : 'inset-ring-neg/60',
                    )}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
