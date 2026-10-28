// Exact numbers and identifiers. Imports no other package here. This file exposes the public API of the package and
// nothing more.

export {
  type ChainId,
  createChainId,
  createNativeAssetReference,
  type EvmChainId,
  type NativeAssetReference,
  type SolanaChainId,
} from './chain/index.ts';
export {
  type Amount,
  addAmounts,
  addRatios,
  compareRatios,
  createAmount,
  createRatio,
  divideRatios,
  divideRounded,
  formatAmount,
  formatRatio,
  multiplyAmount,
  multiplyRatios,
  parseAmount,
  parseRatio,
  type Ratio,
  type Rounding,
  rescaleAmount,
  subtractAmounts,
  subtractRatios,
} from './numeric/index.ts';
export {
  createPoolIdentity,
  type PoolIdentity,
  type PoolIdentityInput,
  poolIdentitiesEqual,
} from './pool/index.ts';
export {
  createPositionIdentity,
  type PositionIdentity,
  type PositionIdentityInput,
  positionIdentitiesEqual,
} from './position/index.ts';
export {
  createProtocolIdentity,
  PROTOCOL_VERSIONS,
  type ProtocolIdentity,
  type ProtocolIdentityInput,
  protocolIdentitiesEqual,
} from './protocol/index.ts';
export {
  alignChainTimestamp,
  type BlockReference,
  type BlockReferenceInput,
  blockReferencesEqual,
  type ChainTimestamp,
  chainTimestampsEqual,
  createBlockReference,
  createChainTimestamp,
} from './time/index.ts';
export {
  createTokenIdentity,
  type TokenIdentity,
  type TokenIdentityInput,
  tokenIdentitiesEqual,
} from './token/index.ts';
