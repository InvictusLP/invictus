import { createChainId } from '@invictus/core';

/** A Solana program a Meteora variant is read from; a program changes only through review. */
export const dlmmProgram = {
  chain: createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'),
  variant: 'dlmm',
  address: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
  source: 'Meteora docs; IDL recorded in idl/sources.json',
} as const;
