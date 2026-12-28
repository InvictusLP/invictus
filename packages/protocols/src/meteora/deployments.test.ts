import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import {
  canonicalIdlSha256,
  idlAccountLayout,
  idlEventLayout,
  meteoraBinArray,
  meteoraBitmapExtensions,
  meteoraDammPools,
  meteoraDammSwaps,
  meteoraLbPair,
  meteoraSwaps,
} from '../../tests/index.ts';
import { dammV2Program, dlmmProgram } from './deployments.ts';
import dammV2Idl from './idl/damm-v2.json' with { type: 'json' };
import dlmmIdl from './idl/dlmm.json' with { type: 'json' };
import sources from './idl/sources.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

describe('deployments', () => {
  it('registers DLMM and DAMM v2 on Solana mainnet with non-empty sources', () => {
    const solana = createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
    expect(dlmmProgram).toMatchObject({
      chain: solana,
      variant: 'dlmm',
      address: sources['dlmm.json'].program,
    });
    expect(dammV2Program).toMatchObject({
      chain: solana,
      variant: 'damm-v2',
      address: sources['damm-v2.json'].program,
    });
    expect(dlmmProgram.source).not.toBe('');
    expect(dammV2Program.source).not.toBe('');
  });
});

describe('IDL sources and layouts', () => {
  it('records provenance and matching canonical hashes for every Meteora IDL', () => {
    expect(Object.keys(sources).sort()).toEqual(['damm-v2.json', 'dlmm.json']);

    const entries = [
      { key: 'dlmm.json', meta: sources['dlmm.json'], idl: dlmmIdl },
      { key: 'damm-v2.json', meta: sources['damm-v2.json'], idl: dammV2Idl },
    ] as const;

    for (const { meta, idl } of entries) {
      expect(meta.fetchedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(idl.address).toBe(meta.program);
      expect(idl.metadata.version).toBe(meta.version);
      expect(canonicalIdlSha256(idl)).toBe(meta.canonicalSha256);
    }
  });

  it('matches DLMM Swap2Evt and account layouts against recorded mainnet fixtures', () => {
    const swap2 = idlEventLayout(dlmmIdl, 'Swap2Evt');
    expect(swap2.byteSize).toBe(155);
    expect(swap2.discriminator).toEqual([46, 116, 82, 215, 148, 27, 84, 77]);
    for (const swap of meteoraSwaps) {
      expect(bytes(swap.event).length).toBe(swap2.byteSize);
    }

    expect(idlAccountLayout(dlmmIdl, 'LbPair').byteSize).toBe(meteoraLbPair.data.length);
    expect(idlAccountLayout(dlmmIdl, 'BinArray').byteSize).toBe(meteoraBinArray.data.length);
    for (const ext of meteoraBitmapExtensions.extensions) {
      expect(idlAccountLayout(dlmmIdl, 'BinArrayBitmapExtension').byteSize).toBe(ext.data.length);
    }
  });

  it('matches DAMM v2 EvtSwap2 and Pool layouts against recorded mainnet fixtures', () => {
    const evtSwap2 = idlEventLayout(dammV2Idl, 'EvtSwap2');
    expect(evtSwap2.byteSize).toBe(188);
    expect(evtSwap2.discriminator).toEqual([189, 66, 51, 168, 38, 80, 117, 153]);
    for (const swap of meteoraDammSwaps.swaps) {
      expect(swap.event.length).toBe(evtSwap2.byteSize);
    }

    const poolLayout = idlAccountLayout(dammV2Idl, 'Pool');
    for (const account of meteoraDammPools.accounts) {
      expect(poolLayout.byteSize).toBe(account.data.length);
    }
  });
});
