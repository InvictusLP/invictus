/** What a call is for: past the stop share of the month only `security` calls go on. */
export type Spend = 'security' | 'other';

/** Units are the provider's own (compute units, credits); every field is a count, never money. */
export type BudgetState = {
  monthCap: number;
  /** Kept back from `other` calls for the end of the month. */
  reserve: number;
  /** Share of the cap (0..1) after which `other` calls stop. */
  stopShare: number;
  usedBeforeToday: number;
  usedToday: number;
  /** Days left in the month, today included, at least 1. */
  daysLeft: number;
};

/**
 * What one day may spend: what is left, after the reserve for `other`, shared over the days left. Spending no more
 * than this each day, and never past the cap, keeps the month under the cap.
 */
export const dailyAllowance = (state: BudgetState, spend: Spend): number => {
  const kept = spend === 'security' ? 0 : state.reserve;
  return Math.max(0, (state.monthCap - kept - state.usedBeforeToday) / Math.max(1, state.daysLeft));
};

export const mayCall = (state: BudgetState, cost: number, spend: Spend): boolean => {
  const used = state.usedBeforeToday + state.usedToday;
  if (used + cost > state.monthCap) return false;
  if (spend === 'other' && used + cost > state.stopShare * state.monthCap) return false;
  return state.usedToday + cost <= dailyAllowance(state, spend);
};

const DAY_MS = 86_400_000;

/**
 * The delay before a loop runs again: its interval stretched by how far today's projected spend runs over the
 * allowance, and never past the next UTC midnight, when the allowance is worked out again. With nothing left to spend
 * that is the wait for midnight itself. Always a delay a timer can hold.
 */
export const stretchedIntervalMs = (
  intervalMs: number,
  projectedToday: number,
  state: BudgetState,
  nowMs: number,
): number => {
  const untilMidnight = DAY_MS - (nowMs % DAY_MS);
  const allowance = dailyAllowance(state, 'other');
  if (allowance === 0) return untilMidnight;
  return Math.min(intervalMs * Math.max(1, projectedToday / allowance), untilMidnight);
};
