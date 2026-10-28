// Schema construction is pure: unused contracts can be removed from browser bundles.
// `GET /v1/network`: what the frame of the terminal shows about the chains, the same for every user. DRAFT for the
// web prototype (2026-10-13): the real shape is decided with the API (WP-38). Every figure is one the API measured
// and stored; a request never causes an upstream call.
import { z } from 'zod';
import { decimal, measured, unixSeconds } from './pools.ts';

const chainStatusSchema = /* @__PURE__ */ z.object({
  /** The chain, in CAIP-2 format. */
  chain: z.string().min(1).max(64),
  /** The asset fees are paid in, and its price in USD. */
  native: z.object({ symbol: z.string().min(1).max(16), priceUsd: measured(decimal) }),
  /** What an ordinary swap costs in fees right now, in USD. */
  gasUsd: measured(decimal),
  /**
   * The RPC providers a user may send transactions through on this chain, and how long each took to answer the API's
   * last check, in milliseconds.
   */
  rpcs: z
    .array(
      z.object({
        id: z.string().min(1).max(32),
        name: z.string().min(1).max(32),
        latencyMs: measured(z.number().int().nonnegative()),
      }),
    )
    .max(8),
});

export const networkStatusSchema = /* @__PURE__ */ z.object({
  chains: z.array(chainStatusSchema).max(32),
  asOf: unixSeconds,
});
export type NetworkStatus = z.infer<typeof networkStatusSchema>;
