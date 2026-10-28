import Image from 'next/image';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** The default picture of a user (`public/images/avatar.svg`): a head and shoulders in grey. Nothing is uploaded. */
const AVATAR = '/images/avatar.svg';

// The frame of the avatar (D58: a frame that changes with the tier), in the language of the army (owner, 2026-10-15):
// each tier adds to the one before, so a higher tier always has the finer frame. One line of white at a strength that
// rises with the tier; the plates are the surface of the page. Cadet: a plain frame. Soldier and Sergeant: corner
// brackets and one or three chevrons on a plate under the picture. Lieutenant and Captain: a second frame, and one or
// two officer's bars on a plate over it; Captain adds rivets at the sides. General: the full frame in white with
// three stars in the brand red, the one colour of the frames. The tier is still written under the avatar: the frame
// is never the only sign of it.

type Step = 1 | 2 | 3 | 4 | 5 | 6;
/** A ladder of another length is mapped onto the six frames by its proportion. */
const stepOf = (level: number, levels: number): Step =>
  Math.min(6, Math.max(1, Math.round((level / Math.max(levels, 1)) * 6))) as Step;

/** The strength of the frame's line, by step: from a faint hairline to white. */
const TONE: Record<Step, string> = {
  1: 'text-white/15',
  2: 'text-white/35',
  3: 'text-white/50',
  4: 'text-white/65',
  5: 'text-white/80',
  6: 'text-white',
};

/** The picture sits from 20 to 100 in a field of 120. */
const frame = (offset: number, width = 1.5) => (
  <rect
    x={20 - offset}
    y={20 - offset}
    width={80 + offset * 2}
    height={80 + offset * 2}
    rx={12 + offset}
    strokeWidth={width}
  />
);

/** Four corner brackets, as on a sight: an L at each corner, outside the frames. */
const brackets = (width: number) => (
  <path strokeWidth={width} d="M7 21V7h14 M99 7h14v14 M113 99v14H99 M21 113H7V99" strokeLinecap="square" fill="none" />
);

const rivets = (
  <g fill="currentColor" stroke="none">
    <circle cx="9" cy="60" r="1.8" />
    <circle cx="111" cy="60" r="1.8" />
  </g>
);

/** A plate over (top) or under (bottom) the picture, on the surface of the page, holding the marks of the rank. */
function Plate({ at, width, children }: { at: 'top' | 'bottom'; width: number; children: ReactNode }) {
  const y = at === 'top' ? 1 : 105;
  return (
    <g>
      <rect x={60 - width / 2} y={y} width={width} height="14" rx="3.5" strokeWidth="1.2" className="fill-app" />
      <g transform={`translate(60 ${y + 7})`}>{children}</g>
    </g>
  );
}

const chevrons = (count: number) => (
  <g strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round">
    {Array.from({ length: count }, (_, index) => {
      const y = (index - (count - 1) / 2) * 3.2 + 1;
      return <path key={y} d={`M-6 ${y + 1.8} L0 ${y - 1.8} L6 ${y + 1.8}`} />;
    })}
  </g>
);

const bars = (count: number) => (
  <g fill="currentColor" stroke="none">
    {Array.from({ length: count }, (_, index) => {
      const x = (index - (count - 1) / 2) * 6;
      return <rect key={x} x={x - 1.75} y="-4" width="3.5" height="8" rx="0.8" />;
    })}
  </g>
);

const star = (x: number) => (
  <path
    key={x}
    transform={`translate(${x} 0)`}
    fill="currentColor"
    stroke="none"
    d="M0 -4.6 L1.4 -1.5 L4.6 -1.4 L2.2 0.8 L2.9 4.1 L0 2.4 L-2.9 4.1 L-2.2 0.8 L-4.6 -1.4 L-1.4 -1.5 Z"
  />
);

const ORNAMENT: Record<Step, ReactNode> = {
  1: frame(0, 1.5),
  2: (
    <>
      {frame(0, 1.5)}
      {brackets(1.5)}
      <Plate at="bottom" width={24}>
        {chevrons(1)}
      </Plate>
    </>
  ),
  3: (
    <>
      {frame(0, 1.5)}
      {brackets(1.5)}
      <Plate at="bottom" width={24}>
        {chevrons(3)}
      </Plate>
    </>
  ),
  4: (
    <>
      {frame(0, 1.5)}
      {frame(5, 1)}
      {brackets(1.8)}
      <Plate at="top" width={22}>
        {bars(1)}
      </Plate>
    </>
  ),
  5: (
    <>
      {frame(0, 1.5)}
      {frame(5, 1)}
      {brackets(1.8)}
      {rivets}
      <Plate at="top" width={28}>
        {bars(2)}
      </Plate>
    </>
  ),
  6: (
    <>
      {frame(0, 2)}
      {frame(5, 1.2)}
      {brackets(2.2)}
      {rivets}
      <Plate at="top" width={42}>
        <g className="text-accent">{[-12, 0, 12].map(star)}</g>
      </Plate>
    </>
  ),
};

/** The user's avatar: the default picture inside the frame of their tier. */
export function Avatar({ level, levels }: { level: number; levels: number }) {
  const step = stepOf(level, levels);
  return (
    <span className="relative flex size-30 shrink-0 items-center justify-center">
      <svg
        aria-hidden
        viewBox="0 0 120 120"
        fill="none"
        stroke="currentColor"
        className={cn('absolute inset-0 size-full overflow-visible', TONE[step])}
      >
        {ORNAMENT[step]}
      </svg>
      <span className="flex size-20 overflow-hidden rounded-panel">
        <Image src={AVATAR} alt="Your avatar" width={96} height={96} priority className="size-full" />
      </span>
    </span>
  );
}
