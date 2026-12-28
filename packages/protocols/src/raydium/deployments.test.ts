import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import {
  canonicalIdlSha256,
  idlAccountLayout,
  idlEventLayout,
  raydiumClmmExtension,
  raydiumClmmPool,
  raydiumClmmSwaps,
  raydiumCpmm,
  raydiumCpmmSwaps,
} from '../../tests/index.ts';
import { raydiumPrograms } from './deployments.ts';
import clmmIdl from './idl/clmm.json' with { type: 'json' };
import cpmmIdl from './idl/cpmm.json' with { type: 'json' };
import sources from './idl/sources.json' with { type: 'json' };

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

describe('deployments', () => {
  it('registers CLMM and CPMM on Solana mainnet with non-empty sources', () => {
    const solana = createChainId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
    expect(raydiumPrograms.map((p) => ({ chain: p.chain, variant: p.variant, address: p.address }))).toEqual([
      { chain: solana, variant: 'cpmm', address: sources['cpmm.json'].program },
      { chain: solana, variant: 'clmm', address: sources['clmm.json'].program },
    ]);
    for (const program of raydiumPrograms) {
      expect(program.source).not.toBe('');
    }
  });
});

describe('IDL sources and layouts', () => {
  it('records provenance and matching canonical hashes for every Raydium IDL', () => {
    expect(Object.keys(sources).sort()).toEqual(['clmm.json', 'cpmm.json']);

    const entries = [
      { key: 'clmm.json', meta: sources['clmm.json'], idl: clmmIdl },
      { key: 'cpmm.json', meta: sources['cpmm.json'], idl: cpmmIdl },
    ] as const;

    for (const { meta, idl } of entries) {
      expect(meta.fetchedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(idl.address).toBe(meta.program);
      expect(idl.metadata.version).toBe(meta.version);
      expect(canonicalIdlSha256(idl)).toBe(meta.canonicalSha256);
    }
    expect(sources['clmm.json'].reconciledFrom.fieldsAdded).toEqual(['trade_fee_0', 'trade_fee_1']);
  });

  it('reconciles CLMM SwapEvent with trade_fee_0 and trade_fee_1 to 221 bytes against mainnet fixtures', () => {
    const swapEvent = idlEventLayout(clmmIdl, 'SwapEvent');
    expect(swapEvent.byteSize).toBe(221);
    expect(swapEvent.discriminator).toEqual([64, 198, 205, 232, 38, 8, 113, 226]);
    expect(swapEvent.fields.slice(-3).map((f) => ({ name: f.name, type: f.type }))).toEqual([
      { name: 'tick', type: 'i32' },
      { name: 'trade_fee_0', type: 'u64' },
      { name: 'trade_fee_1', type: 'u64' },
    ]);
    for (const swap of raydiumClmmSwaps.swaps) {
      expect(swap.event.length).toBe(swapEvent.byteSize);
    }

    expect(idlAccountLayout(clmmIdl, 'PoolState').byteSize).toBe(raydiumClmmPool.data.length);
    expect(idlAccountLayout(clmmIdl, 'AmmConfig').byteSize).toBe(raydiumClmmSwaps.config.data.length);
    expect(idlAccountLayout(clmmIdl, 'TickArrayBitmapExtension').byteSize).toBe(
      raydiumClmmExtension.account.data.length,
    );
  });

  it('matches CPMM SwapEvent and account layouts against recorded mainnet fixtures', () => {
    const swapEvent = idlEventLayout(cpmmIdl, 'SwapEvent');
    expect(swapEvent.byteSize).toBe(170);
    expect(swapEvent.discriminator).toEqual([64, 198, 205, 232, 38, 8, 113, 226]);
    for (const swap of raydiumCpmmSwaps) {
      expect(bytes(swap.event).length).toBe(swapEvent.byteSize);
    }

    expect(idlAccountLayout(cpmmIdl, 'PoolState').byteSize).toBe(raydiumCpmm.pool.data.length);
    expect(idlAccountLayout(cpmmIdl, 'AmmConfig').byteSize).toBe(raydiumCpmm.config.data.length);
  });
});
