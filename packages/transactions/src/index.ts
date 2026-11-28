// The public API of the package and nothing more.

export type { Call, Decoded, Hex, Leaf, Refusal, RefusalReason } from './decode/call.ts';
export { type ApproveCall, erc20 } from './decode/erc20.ts';
export { MULTICALL_SELECTOR, selfMulticall } from './decode/multicall.ts';
export { type MintShape, type PositionCall, positionManager } from './decode/position-manager.ts';
export {
  type ContractEntry,
  createRegistry,
  type LeafEntry,
  type Registry,
  type SelectorEntry,
  type WrapperEntry,
} from './decode/registry.ts';
export { type SwapCall, swapRouter } from './decode/swap-router.ts';
export { type DecodeLimits, decodeCalls, defaultLimits } from './decode/tree.ts';
export { type UnwrapCall, type WrapCall, wrappedNative } from './decode/wrapped-native.ts';
export { chargeRate, type RateOverride } from './fee/rate.ts';
export { type FeeSplit, feeOf } from './fee/split.ts';
export {
  type ContractRole,
  type Intent,
  type IntentRefusalReason,
  type PositionStep,
  positionIntent,
} from './intent/position.ts';
export {
  type SwapIntent as EvmSwapIntent,
  type SwapRefusalReason,
  type SwapRole,
  type SwapStep,
  swapBounds,
  swapIntent as evmSwapIntent,
} from './intent/swap.ts';
export {
  type Allowance,
  type Asset,
  type AssetBound,
  type BalanceChange,
  type Bounds,
  type BoundsRefusal,
  boundsFrom,
  checkBounds,
  checkGrants,
  type Grant,
  type GrantRefusal,
} from './simulate/bounds.ts';
export { ethSimulatePort, type SimulateRpc } from './simulate/eth-simulate.ts';
export { type SimulationPort, type SimulationResult, type Verified, verifySimulation } from './simulate/verify.ts';
export {
  buildCpmmSwapBaseInput,
  buildDammSwap,
  buildDlmmAddLiquidity,
  buildDlmmRemoveLiquidity,
  buildDlmmSwap2,
  composeCpmmSwap,
  composeDammSwap,
  composeDlmmSwap,
  type DlmmStrategy,
} from './solana/build.ts';
export {
  createSolanaRegistry,
  decodeSolanaTransaction,
  type InstructionDecoder,
  MAX_SOLANA_INSTRUCTIONS,
  type ProgramEntry,
  type SolanaDecoded,
  type SolanaLeaf,
  type SolanaRefusal,
  type SolanaRefusalReason,
  type SolanaRegistry,
} from './solana/decode.ts';
export { type SolanaIntent, type SolanaIntentRefusalReason, type SwapIntent, swapIntent } from './solana/intent.ts';
export {
  type LiquidityIntent,
  type LiquidityIntentRefusalReason,
  type LiquidityIntentResult,
  type LiquidityVerified,
  liquidityIntent,
  verifyLiquiditySimulation,
} from './solana/liquidity.ts';
export {
  createSolanaSimulationPort,
  type RawAccount,
  type SimulationReads,
  tokenAccountOf,
} from './solana/port.ts';
export {
  associatedTokenProgram,
  computeBudgetProgram,
  meteoraDammProgram,
  meteoraDlmmProgram,
  raydiumClmmProgram,
  raydiumCpmmProgram,
  systemProgram,
  tokenProgram,
} from './solana/programs.ts';
export {
  reviewSolanaLiquidity,
  reviewSolanaSwap,
  type SolanaLiquidityReview,
  type SolanaSwapReview,
  wireDigest,
} from './solana/review.ts';
export {
  type SolanaSimulation,
  type SolanaSimulationPort,
  type SolanaVerified,
  type TokenAccountState,
  verifySwapSimulation,
} from './solana/verify.ts';
