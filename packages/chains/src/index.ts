// The RPC transport: endpoints, tiers, breakers, channels and the chain registry. Imports `core` and
// `observability` only.

export { ChainError, type ErrorKind } from './errors.ts';
export { type BaseProofInput, readBaseProofInput } from './evm/base-proof.ts';
export { bloomBits, bloomHas } from './evm/bloom.ts';
export { FEE_PERCENTILES, type GasFees, readGasFees } from './evm/fees.ts';
export { readHead, readHeaderAt, readSafe } from './evm/head.ts';
export { createHeaderRing, type Header, type HeaderRing } from './evm/headers.ts';
export { getLogs, getLogsWithHeaders, type LogsQuery, type RawLog, validateLogs } from './evm/logs.ts';
export { type Member, type MemberResult, MULTICALL3, type MulticallLimits, multicall } from './evm/multicall.ts';
export {
  parseTokenMetadata,
  readTokenMetadata,
  type TokenMetadata,
  tokenMetadataMembers,
} from './evm/token-metadata.ts';
export { type ChainSpec, chainsEnv, endpointsFromEnv, evmChains, solanaChain } from './registry/index.ts';
export { getAccounts, type SolanaAccount } from './svm/accounts.ts';
export { type SimulatedAccounts, simulateAccounts } from './svm/simulate.ts';
export { readSlot } from './svm/slot.ts';
export {
  getBlockHash,
  getSignatures,
  getTransaction,
  type SignatureInfo,
  type SolanaTransaction,
} from './svm/transactions.ts';
export { type Channel, channels } from './transport/channels.ts';
export type { EndpointConfig, EndpointStats, Fetch, Log } from './transport/endpoint.ts';
export { type CallRequest, createTransport, type Transport, type TransportOptions } from './transport/index.ts';
export { defaultTransportSettings, type TransportSettings, transportSettingsSchema } from './transport/settings.ts';
export { type MethodClass, type Tier, tiers } from './transport/tiers.ts';
