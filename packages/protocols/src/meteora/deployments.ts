import { createChainId } from '@invictus/core';

/** A Solana program a Meteora variant is read from; a program changes only through review. */
export const dlmmProgram = {
  chain: createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  variant: 'dlmm',
  address: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
  source: 'program address of the IDL recorded in idl/sources.json; owner of the mainnet LbPair fixture',
} as const;

export const dammV2Program = {
  chain: createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  variant: 'damm-v2',
  address: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG',
  source:
    'owner of two mainnet Pool accounts read through getMultipleAccounts (tests/fixtures/meteora-damm-pools.json)',
} as const;
