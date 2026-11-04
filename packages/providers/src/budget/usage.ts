import { z } from 'zod';

const MICRO = 1_000_000;

const codexUsage = z.object({
  data: z.object({ usageData: z.object({ total: z.object({ computeUnits: z.coerce.number().min(0) }) }) }),
});

/** The compute units a Codex answer reports for itself (micro-units on the wire); absent when it reports none. */
export const codexCost = (body: unknown): number | undefined => {
  const parsed = codexUsage.safeParse(body);
  return parsed.success ? parsed.data.data.usageData.total.computeUnits / MICRO : undefined;
};
