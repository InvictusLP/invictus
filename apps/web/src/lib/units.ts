// A token amount on the wire is base-unit integer text read beside the token's decimals (ADR-0024). The screens write
// it as decimal text; the arithmetic stays in bigint (`@invictus/core`).
import { formatAmount, fromUnits } from '@invictus/core';

/** A token amount in base units as decimal text at the token's decimals: `1500000` at 6 is `1.500000`. */
export const unitsText = (units: string, decimals: number): string => formatAmount(fromUnits(units, decimals));
