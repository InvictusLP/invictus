/** The generic cell rate algorithm as a plain function: the model that the Redis script must agree with. */
export type Cell = { tat: number };

export function spend(
  cell: Cell,
  now: number,
  cost: number,
  interval: number,
  tolerance: number,
): { allowed: boolean; retryAfterMs: number } {
  const tat = Math.max(cell.tat, now);
  const next = tat + cost * interval;
  if (next - now > tolerance + interval) return { allowed: false, retryAfterMs: next - now - tolerance - interval };
  cell.tat = next;
  return { allowed: true, retryAfterMs: 0 };
}
