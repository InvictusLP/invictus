// The portfolio's summary, performance, history, calendar, replay and open positions are the contract's shapes
// (`@invictus/contracts`); this file keeps the web's old import path alive until every importer uses the contract.
// The wallet list below is still the web's own until the wallets domain moves.
import {
  type PortfolioPerformance,
  type PortfolioSummary,
  type PositionList,
  poolSummaryObject,
  type portfolioHistoryPageSchema,
} from '@invictus/contracts';
import { z } from 'zod';
import { decimal, measured, unixSeconds } from '../public/index.ts';

export {
  PORTFOLIO_GROUPS,
  PORTFOLIO_PERIODS,
  POSITION_BAR_LIMIT,
  type PortfolioCalendar,
  type PortfolioPerformance,
  type PortfolioSummary,
  type PositionList,
  type PositionReplay,
  portfolioCalendarSchema,
  portfolioHistoryPageSchema,
  portfolioPerformanceSchema,
  portfolioSummarySchema,
  positionListSchema,
  positionReplaySchema,
  RANGE_STATES,
} from '@invictus/contracts';

export type AllocationSlice = PortfolioSummary['allocation']['chain'][number];
export type ResultRow = PortfolioPerformance['rows'][number];
export type PortfolioHistoryPage = z.infer<typeof portfolioHistoryPageSchema>;
export type OpenPosition = PositionList['positions'][number];

const usd = /* @__PURE__ */ measured(decimal);
const token = /* @__PURE__ */ poolSummaryObject.shape.base;

const holding = /* @__PURE__ */ z.object({
  token,
  /** The chain the balance is on, in CAIP-2 format. */
  chain: z.string().min(1).max(64),
  /** The token's decimals on this chain, so an amount is never written to more places than it has. */
  decimals: z.number().int().min(0).max(36),
  /**
   * Of a stable coin or a wrapped asset: `canonical`, issued on this chain by its issuer (Circle's USDC on Base), or
   * `bridged`, a bridge's token standing for it (USDbC). Two such tokens are never added up as one. Null for others.
   */
  issuance: z.enum(['canonical', 'bridged']).nullable(),
  /**
   * Why the holding is listed (owner, 2026-10-24): `registry`, a token of the Invictus token list (`GET /v1/tokens`),
   * or `discovered`, a token found in the wallet's balance on chain that is not on the list yet (a new token), shown
   * because it has a price and passed the honeypot check.
   */
  listing: z.enum(['registry', 'discovered']),
  /** What the wallet holds on the chain, in token units. Its worth is `valueUsd`. */
  amount: decimal,
  /** The part of `amount` held for an operation in flight: in the wallet, not spendable until it ends. */
  reserved: decimal,
  /** `amount` less `reserved`: what an action may spend. Given by the API, never worked out in the browser. */
  available: decimal,
  /** On its way to this wallet by a bridge: not in `amount`, not in `valueUsd`, not spendable, counted nowhere else. */
  inTransit: decimal,
  priceUsd: usd,
  valueUsd: usd,
  /** The holding's part of its wallet, in percent. */
  percent: decimal,
});

/**
 * The wallets of the account and what each holds, read from the wallet's balances on chain (owner, 2026-10-24): every
 * token of the token list it holds, and every other token it holds that has a price and is not a honeypot. A token
 * with no price or no worth (dust, an airdrop of spam) and a honeypot are left out, so a holding is always worth
 * something and can be sold.
 */
export const walletListSchema = /* @__PURE__ */ z.object({
  /** Every wallet together. */
  totalUsd: usd,
  wallets: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().min(1).max(40),
        /** `embedded` is a wallet the wallet vendor made for the account; `linked` is the user's own, connected. */
        kind: z.enum(['embedded', 'linked']),
        family: z.enum(['evm', 'solana']),
        address: z.string().min(1).max(64),
        valueUsd: usd,
        /** The wallet's part of every wallet together, in percent. */
        percent: decimal,
        holdings: z.array(holding).max(100),
      }),
    )
    .max(20),
  asOf: unixSeconds,
});
export type WalletList = z.infer<typeof walletListSchema>;
