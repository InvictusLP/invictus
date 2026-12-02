import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createFakeFetch, createManualClock, result } from '../../tests/index.ts';
import { base } from '../registry/base.ts';
import { ethereum } from '../registry/ethereum.ts';
import { createTransport } from '../transport/index.ts';
import { defaultTransportSettings } from '../transport/settings.ts';
import { type BaseProofInput, readBaseProofInput } from './base-proof.ts';

const captured = JSON.parse(
  readFileSync(new URL('../../rust/tests/fixtures/base-64962255.jsonl', import.meta.url), 'utf8'),
) as Pick<BaseProofInput, 'block' | 'receipts'> & { anchor: BaseProofInput['block'] };
const height = 64_962_255;

function endpoint(id: string, reply: Parameters<typeof createFakeFetch>[0], { fallback = false, spec = base } = {}) {
  const { fetch, calls } = createFakeFetch(reply);
  const transport = createTransport({
    spec,
    endpoints: [
      { id, tier: 'primary', url: `https://${id}.example.test/` },
      ...(fallback ? [{ id: 'fallback', tier: 'secondary' as const, url: 'https://fallback.example.test/' }] : []),
    ],
    settings: defaultTransportSettings,
    clock: createManualClock(),
    fetch,
    log: { warn() {} },
  });
  return { transport, calls };
}

describe('readBaseProofInput', () => {
  it('uses the independent witness height and asks for the full block and receipts by its hash', async () => {
    const witness = endpoint('witness', () => result(captured.anchor));
    const reader = endpoint('reader', ({ method }) =>
      result(method === 'eth_getBlockByHash' ? captured.block : captured.receipts),
    );
    const input = await readBaseProofInput(witness.transport, reader.transport, 'live', height);
    expect(input.anchor).toEqual({
      hash: captured.anchor.hash,
      number: height,
      parentHash: captured.anchor.parentHash,
    });
    expect(input.block).toEqual(captured.block);
    expect(input.receipts).toEqual(captured.receipts);
    expect(witness.calls).toMatchObject([{ method: 'eth_getBlockByNumber', params: [captured.anchor.number, false] }]);
    expect(reader.calls).toMatchObject([
      { method: 'eth_getBlockByHash', params: [captured.anchor.hash, true] },
      { method: 'eth_getBlockReceipts', params: [captured.anchor.hash] },
    ]);
  });

  it('fails over a wrong block and then a same-hash short receipt list', async () => {
    const witness = endpoint('witness', () => result(captured.anchor));
    const reader = endpoint(
      'reader',
      ({ method, url }) => {
        const isPrimary = url.includes('reader.');
        if (method === 'eth_getBlockByHash')
          return result(isPrimary ? { ...captured.block, hash: `0x${'0'.repeat(64)}` } : captured.block);
        return result(isPrimary ? captured.receipts.slice(0, -1) : captured.receipts);
      },
      { fallback: true },
    );
    const input = await readBaseProofInput(witness.transport, reader.transport, 'live', height);
    expect(input.receipts).toHaveLength(35);
    expect(reader.transport.stats()).toMatchObject({ reader: { invalid: 2 }, fallback: { calls: 2, invalid: 0 } });
  });

  it('refuses an equal-sized receipt list with wrong transaction identity', async () => {
    const witness = endpoint('witness', () => result(captured.anchor));
    const first = captured.receipts[0];
    const second = captured.receipts[1];
    if (!first || !second) throw new Error('expected two fixture receipts');
    const wrong = [{ ...first, transactionHash: second.transactionHash }, ...captured.receipts.slice(1)];
    const reader = endpoint('reader', ({ method }) => result(method === 'eth_getBlockByHash' ? captured.block : wrong));
    await expect(readBaseProofInput(witness.transport, reader.transport, 'live', height)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(reader.transport.stats()).toMatchObject({ reader: { invalid: 1 } });
  });

  it('refuses shared, foreign or malformed requests before asking either provider', async () => {
    const witness = endpoint('witness', () => result(captured.anchor));
    const foreign = endpoint('foreign', () => result(captured.block), { spec: ethereum });
    const reader = endpoint('reader', () => result(captured.block));
    for (const [transport, heightToRead] of [
      [witness.transport, height],
      [foreign.transport, height],
      [reader.transport, -1],
    ] as const) {
      await expect(readBaseProofInput(witness.transport, transport, 'live', heightToRead)).rejects.toMatchObject({
        kind: 'request',
      });
    }
    expect([...reader.calls, ...witness.calls, ...foreign.calls]).toEqual([]);
  });
});
