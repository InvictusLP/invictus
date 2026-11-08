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
export type { SolanaLeaf } from './decode/solana/programs.ts';
export {
  decodeSolana,
  defaultSolanaPolicy,
  type SolanaDecoded,
  type SolanaPolicy,
  type SolanaRefusal,
  type SolanaRefusalReason,
} from './decode/solana/tree.ts';
export { type DecodeLimits, decodeCalls, defaultLimits } from './decode/tree.ts';
export { type FeeSplit, feeOf } from './fee/split.ts';
export {
  type ContractRole,
  type Intent,
  type IntentRefusalReason,
  type PositionStep,
  positionIntent,
} from './intent/position.ts';
export {
  type Asset,
  type AssetBound,
  type BalanceChange,
  type Bounds,
  type BoundsRefusal,
  boundsFrom,
  checkBounds,
} from './simulate/bounds.ts';
export {
  type SolanaSimulationPort,
  type SolanaSimulationResult,
  type SolanaVerified,
  verifySolanaSimulation,
} from './simulate/solana.ts';
export { type SimulationPort, type SimulationResult, type Verified, verifySimulation } from './simulate/verify.ts';
