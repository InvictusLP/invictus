import { solanaChain } from '@invictus/chains';
import { fromBase58, meteora, raydium } from '@invictus/protocols';
import type { RegistrySeed } from '../../engine/store/seed.ts';

const programs = [
  {
    protocol: 'meteora',
    program: meteora.dlmmProgram,
    family: 'bin',
    positionModel: 'bin_shares',
    feeKind: 'dynamic',
    feesAccrue: 'in_bins',
  },
  {
    protocol: 'meteora',
    program: meteora.dammV2Program,
    family: 'ranged',
    positionModel: 'nft',
    feeKind: 'scheduled',
    feesAccrue: 'claimable',
  },
  ...raydium.raydiumPrograms.map((program) =>
    program.variant === 'cpmm'
      ? {
          protocol: 'raydium',
          program,
          family: 'reserve',
          positionModel: 'lp_token',
          feeKind: 'mutable',
          feesAccrue: 'in_reserves',
        }
      : {
          protocol: 'raydium',
          program,
          family: 'tick',
          positionModel: 'nft',
          feeKind: 'fixed',
          feesAccrue: 'claimable',
        },
  ),
];

export const solanaRegistrySeed: RegistrySeed = {
  chains: [{ id: solanaChain.id, vm: 'svm', reorgWindow: 1 }],
  deployments: programs.map(({ program, ...shape }) => {
    const address = fromBase58(program.address);
    if (address?.length !== 32) throw new Error(`invalid ${shape.protocol}/${program.variant} program address`);
    return {
      ...shape,
      chain: program.chain,
      vm: 'svm',
      variant: program.variant,
      source: program.source,
      role: 'program',
      addressHex: Buffer.from(address).toString('hex'),
      poolModel: 'account',
      hooked: false,
    };
  }),
};
