import type { SecurityCheck } from '@invictus/contracts';
import { addRatios, createRatio, formatRatio, multiplyRatios, parseRatio, type Ratio } from '@invictus/core';

/** What a security provider read for one token; a figure it did not read is left out, never zero. */
export type SecurityAnswer = {
  checks: { check: SecurityCheck; risk: 'none' | 'caution' | 'danger' }[];
  /** Percent, as decimal text. */
  buyTaxPercent?: string;
  sellTaxPercent?: string;
  holders?: number;
  topHoldersPercent?: string;
  lockedLiquidityPercent?: string;
};

const PERCENT_DECIMALS = 6;
const HUNDRED = createRatio(100n, 1n);

/** The sum of fractions (`0.05`) as percent text (`5.000000`), rounded down at the sixth decimal. */
export const fractionsAsPercent = (fractions: readonly string[]): string =>
  formatRatio(
    multiplyRatios(fractions.map(parseRatio).reduce<Ratio>(addRatios, createRatio(0n, 1n)), HUNDRED),
    PERCENT_DECIMALS,
    'floor',
  );
