// Exact numbers and identifiers. Imports nothing from the workspace. This file is the package's public API
// and nothing more.

export { base58, fromBase58 } from './chain/address.ts';
export { type ChainId, createChainId, type EvmChainId, type SolanaChainId } from './chain/identity.ts';
export { CHAIN_SLUGS, type ChainSlug, chainIdOf, slugOf } from './chain/slug.ts';
export {
  type Amount,
  addAmounts,
  createAmount,
  formatAmount,
  multiplyAmount,
  parseAmount,
  rescaleAmount,
  subtractAmounts,
} from './numeric/amount.ts';
export { DECIMAL_PATTERN, isDecimal } from './numeric/decimal.ts';
export {
  addRatios,
  compareRatios,
  createRatio,
  divideRatios,
  formatRatio,
  multiplyRatios,
  parseRatio,
  type Ratio,
  subtractRatios,
} from './numeric/ratio.ts';
export { divideRounded, type Rounding } from './numeric/rounding.ts';
export { fromUnits, isUnits, toUnits, UNITS_PATTERN } from './numeric/units.ts';
export {
  createPoolIdentity,
  type PoolIdentity,
  type PoolIdentityInput,
  poolIdentitiesEqual,
} from './pool/identity.ts';
export {
  createTokenIdentity,
  type TokenIdentity,
  type TokenIdentityInput,
  tokenIdentitiesEqual,
} from './token/identity.ts';
