import { z } from 'zod';

const MICRO = 1_000_000;

/** One call never costs more than a million compute units; a larger figure is a malformed answer, not a cost. */
const MAX_MICRO = 1_000_000 * MICRO;

const microUnits = z.union([
  z.int().min(0).max(MAX_MICRO),
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number)
    .pipe(z.int().max(MAX_MICRO)),
]);

// The query asks for `usageData { total { computeUnits } }` and nothing else, so those two objects are ours and strict;
// `data` also holds the query's own result.
const codexUsage = z.object({
  data: z.object({
    usageData: z.strictObject({ total: z.strictObject({ computeUnits: microUnits }) }),
  }),
});

/** The compute units a Codex answer reports for itself (micro-units on the wire); absent when it reports none. */
export const codexCost = (body: unknown): number | undefined => {
  const parsed = codexUsage.safeParse(body);
  return parsed.success ? parsed.data.data.usageData.total.computeUnits / MICRO : undefined;
};
