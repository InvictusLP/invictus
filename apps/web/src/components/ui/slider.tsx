'use client';

import { Slider as Primitive } from 'radix-ui';
import { cn } from '@/lib/cn';

type RangeSliderProps = {
  /** The two ends of the range, the lower one first. */
  value: readonly [number, number];
  onValueChange?: (value: [number, number]) => void;
  min: number;
  max: number;
  step: number;
  /** The names of the two handles, for a screen reader. */
  labels: readonly [string, string];
  /** A range that is shown and cannot be moved: the handles shrink to marks, and the range keeps its strength. */
  readOnly?: boolean;
};

/**
 * A range on a line, with a handle at each end (DESIGN.md 7, Range slider). The part between the handles is green, as
 * the chosen segment of a selector is (owner, 2026-10-23), and white read-only, as in the settings; nothing about it
 * is red. A thin mark stands at the middle of the line, the point the range is measured from. The
 * handles cannot cross, and each moves by `step` with the pointer or the arrow keys. Read-only, it is a picture of a
 * range: the same line, with marks for handles.
 */
export function RangeSlider({ value, onValueChange, min, max, step, labels, readOnly = false }: RangeSliderProps) {
  return (
    <Primitive.Root
      value={[...value]}
      onValueChange={(next) => {
        const [low, high] = next;
        if (low !== undefined && high !== undefined) onValueChange?.([low, high]);
      }}
      min={min}
      max={max}
      step={step}
      minStepsBetweenThumbs={1}
      disabled={readOnly}
      className="relative flex h-5 w-full touch-none select-none items-center"
    >
      <Primitive.Track className="relative h-1 w-full grow rounded-pill bg-fill-3">
        <Primitive.Range
          className={cn(
            'absolute h-full rounded-pill transition-colors duration-200 ease-ui',
            readOnly ? 'bg-white/70' : 'bg-pos',
          )}
        />
      </Primitive.Track>
      {/* The middle of the line, above the track and under the handles. */}
      <span aria-hidden className="-translate-x-1/2 pointer-events-none absolute left-1/2 h-3 w-px bg-fg-dim" />
      {labels.map((label) => (
        <Primitive.Thumb
          key={label}
          aria-label={label}
          className={cn(
            'block rounded-full bg-white transition-all duration-200 ease-ui',
            readOnly
              ? 'size-2.5 bg-white ring-2 ring-well'
              : 'size-4 cursor-grab inset-ring-4 inset-ring-pos hover:scale-110 active:cursor-grabbing',
          )}
        />
      ))}
    </Primitive.Root>
  );
}
