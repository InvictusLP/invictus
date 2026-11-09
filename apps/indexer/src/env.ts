import { chainsEnv, evmChains } from '@invictus/chains';
import { parseEnv, probeEnv } from '@invictus/config';
import { createChainId } from '@invictus/core';
import { z } from 'zod';

// `createChainId` owns what a chain id is; it throws on anything else.
const chainId = z.string().refine((text) => {
  try {
    createChainId(text);
    return true;
  } catch {
    return false;
  }
});

/** This app's variables, composed with the fragments of the packages it uses. This file alone reads the environment. */
const indexerEnv = {
  ...chainsEnv,
  ...probeEnv,
  // One dedicated operator per chain; never part of the live transport fallback list.
  ...Object.fromEntries(
    evmChains.map((spec) => [
      `AUDIT_RPC_${spec.slug}`,
      z
        .url({ protocol: /^https?$/ })
        .max(2048)
        .optional(),
    ]),
  ),
  /** The Postgres the indexer writes; the range check reads it. */
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  /** The cache Redis, where live pool fields are kept. */
  CACHE_REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  /** Comma-separated chain ids this process follows; absent means every configured chain. */
  INDEXER_CHAINS: z
    .string()
    .max(1024)
    .transform((text) => text.split(',').map((part) => part.trim()))
    .pipe(z.array(chainId).min(1).max(16))
    .optional(),
};

export const loadEnv = (source: Readonly<Record<string, string | undefined>> = process.env) =>
  parseEnv(source, indexerEnv);
