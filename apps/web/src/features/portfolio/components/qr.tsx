import { LogoMark } from '@/components/identity/logo-mark';
import { qrCode } from '../model/qr';

/** The light margin around a code, and the room cleared in its middle for the mark, in modules. */
const QUIET = 2;
const HOLE = 9;

/**
 * The QR code of an address, drawn for this terminal: dots for its modules, rounded squares for its three finders,
 * and the mark in its middle. It is dark on light, as a code must be to be read by every scanner, and the code is
 * made at the highest level of error correction, so the modules the mark covers are recovered. Null when the
 * address is longer than a code holds.
 */
export function Qr({ value, label }: { value: string; label: string }) {
  const code = qrCode(value);
  if (!code) return null;
  const { size, dark } = code;
  const side = size + QUIET * 2;
  const from = (size - HOLE) / 2;
  const finder = (row: number, column: number) =>
    row < 7 && (column < 7 || column >= size - 7) ? true : row >= size - 7 && column < 7;
  const hole = (row: number, column: number) =>
    row >= from && row < from + HOLE && column >= from && column < from + HOLE;
  return (
    <div className="relative aspect-square w-full overflow-hidden rounded-card bg-light">
      <svg role="img" aria-label={label} viewBox={`${-QUIET} ${-QUIET} ${side} ${side}`} className="size-full fill-ink">
        {dark.flatMap((line, row) =>
          line.map((on, column) =>
            on && !finder(row, column) && !hole(row, column) ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: row and column are the stable geometric identity of a QR module.
              <circle key={`${row}-${column}`} cx={column + 0.5} cy={row + 0.5} r="0.43" />
            ) : null,
          ),
        )}
        {[
          [0, 0],
          [0, size - 7],
          [size - 7, 0],
        ].map(([row = 0, column = 0]) => (
          <g key={`${row}-${column}`}>
            <rect x={column} y={row} width="7" height="7" rx="2.1" />
            <rect x={column + 1} y={row + 1} width="5" height="5" rx="1.4" className="fill-light" />
            <rect x={column + 2} y={row + 2} width="3" height="3" rx="0.95" />
          </g>
        ))}
      </svg>
      <span className="absolute top-1/2 left-1/2 flex size-1/5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-control bg-ink p-1.5">
        <LogoMark className="size-full" />
      </span>
    </div>
  );
}
