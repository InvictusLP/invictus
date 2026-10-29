// A metered provider's spend and its limits (providers.md §5): past the daily share the worker stretches intervals;
// at 90% of the month it stops all but security calls.
import { z } from 'zod';
import { count } from '../common.ts';
import { providerId } from './observations.ts';

/** A UTC day, `2026-10-30`. */
export const budgetDay = /* @__PURE__ */ z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'not a day')
  .refine((text) => new Date(`${text}T00:00:00Z`).toISOString().startsWith(text), 'not a calendar day');

/** What one provider has spent on one day, in the provider's own cost unit (credits, CU or calls). */
export const providerUsage = /* @__PURE__ */ z.strictObject({
  provider: providerId,
  day: budgetDay,
  spent: count,
});
export type ProviderUsage = z.infer<typeof providerUsage>;

export const providerBudget = /* @__PURE__ */ z
  .strictObject({
    provider: providerId,
    monthCap: count,
    dailyShare: count,
  })
  .refine((budget) => budget.dailyShare <= budget.monthCap, {
    message: 'a daily share cannot exceed the month cap',
    path: ['dailyShare'],
  });
export type ProviderBudget = z.infer<typeof providerBudget>;
