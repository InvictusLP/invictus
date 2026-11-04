import {
  createHeaderRing,
  type Member,
  type MemberResult,
  type MulticallLimits,
  multicall,
  readHead,
  type Transport,
} from '@invictus/chains';

/** How a process reads one chain: at its head block, or at a block it names. Multicalls are pinned to their block. */
export function chainReads(transport: Transport, limits: () => MulticallLimits) {
  const ring = createHeaderRing(8);
  return {
    head: async (members: readonly Member[]) => {
      const head = await readHead(transport, 'live', ring);
      return { block: head.number, results: await multicall(transport, 'live', members, limits(), head.number) };
    },
    at: (members: readonly Member[], block: number): Promise<MemberResult[]> =>
      multicall(transport, 'live', members, limits(), block),
  };
}

export type ChainReads = ReturnType<typeof chainReads>;
