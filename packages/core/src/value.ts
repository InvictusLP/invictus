// ADR-0024: a value is exact, stale with its age, unavailable with its reason, or disputed with both values.

export interface Sourced<T> {
  readonly value: T;
  /** Who said it: a chain read, a provider, a computation. */
  readonly source: string;
  /** When it was observed, in milliseconds since the epoch. */
  readonly at: number;
}

export type Value<T> =
  | ({ readonly state: 'exact' } & Sourced<T>)
  | ({ readonly state: 'stale'; readonly ageMs: number } & Sourced<T>)
  | { readonly state: 'unavailable'; readonly reason: string }
  | { readonly state: 'disputed'; readonly values: readonly [Sourced<T>, Sourced<T>] };

export function unavailable(reason: string): Value<never> {
  return { state: 'unavailable', reason };
}

/**
 * Ages an observation: exact while younger than `freshMs`, stale until `staleMs`, unavailable after. An observation
 * from the future (clock skew) counts as age zero.
 */
export function aged<T>(observed: Sourced<T>, now: number, limits: { freshMs: number; staleMs: number }): Value<T> {
  const ageMs = Math.max(0, now - observed.at);
  if (ageMs < limits.freshMs) return { state: 'exact', ...observed };
  if (ageMs < limits.staleMs) return { state: 'stale', ageMs, ...observed };
  return unavailable(`older than ${limits.staleMs} ms`);
}

/** Whether a value carries a number that may be shown or used: exact or stale. */
export function isKnown<T>(value: Value<T>): value is Extract<Value<T>, { state: 'exact' | 'stale' }> {
  return value.state === 'exact' || value.state === 'stale';
}
