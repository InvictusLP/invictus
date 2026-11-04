import type { ChainSlug } from '@invictus/core';
import { chainIdOf } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import type { SecurityAnswer } from './security.ts';

const BASE = 'https://api.honeypot.is/v2/IsHoneypot';

/** Honeypot.is simulates a buy and a sell on these chains only; any other answers 400. */
const SUPPORTED = ['ethereum', 'bsc', 'base'] as const satisfies readonly ChainSlug[];
const isSupported = (chain: ChainSlug): chain is (typeof SUPPORTED)[number] => SUPPORTED.some((c) => c === chain);

const taxPercent = z.number().min(0).max(100);
const answer = z.object({
  simulationSuccess: z.boolean(),
  honeypotResult: z.object({ isHoneypot: z.boolean() }).optional(),
  simulationResult: z.object({ buyTax: taxPercent, sellTax: taxPercent }).optional(),
});

/** One Honeypot.is simulation of a buy and a sell: the verdict and the taxes it measured, in percent. */
export const honeypotSecurity = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<SecurityAnswer>> => {
  if (!isSupported(chain)) return { reading: { unavailable: 'chain not covered by this provider' }, cost: 0 };
  const chainId = chainIdOf(chain).split(':')[1];
  const fetched = await callJson(deps, `${BASE}?address=${encodeURIComponent(address)}&chainID=${chainId}`, answer);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const { simulationSuccess, honeypotResult, simulationResult } = fetched.body;
  // A failed simulation says nothing about the token: it is not a pass and not a taxless token.
  if (!simulationSuccess || honeypotResult === undefined) {
    return { reading: { unavailable: 'simulation did not complete' }, cost: 1 };
  }
  const value: SecurityAnswer = {
    checks: [{ check: 'honeypot', risk: honeypotResult.isHoneypot ? 'danger' : 'none' }],
    ...(simulationResult === undefined
      ? {}
      : { buyTaxPercent: simulationResult.buyTax.toFixed(6), sellTaxPercent: simulationResult.sellTax.toFixed(6) }),
  };
  return { reading: { value, source: 'honeypot', observedAt: deps.now() }, cost: 1 };
};
