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
export { type FeeSplit, feeOf } from './fee/split.ts';
export {
  type ContractRole,
  type Intent,
  type IntentRefusalReason,
  type PositionStep,
  positionIntent,
} from './intent/position.ts';
export {
  type SwapIntent,
  type SwapRefusalReason,
  type SwapRole,
  type SwapStep,
  swapBounds,
  swapIntent,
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
