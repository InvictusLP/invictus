import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseProofInput } from '@invictus/chains';
import { describe, expect, it, vi } from 'vitest';
import { runBaseShadow } from './shadow.ts';

const hash = `0x${'a'.repeat(64)}`;
const parentHash = `0x${'b'.repeat(64)}`;
const topic = `0x${'c'.repeat(64)}`;
const address = `0x${'d'.repeat(40)}`;
const input: BaseProofInput = {
  anchor: { number: 17, hash, parentHash },
  block: { number: '0x11', hash, parentHash, transactionsRoot: hash, receiptsRoot: hash, transactions: [] },
  receipts: [],
};

const indexer = `
const [url, mode, address, topic, signalMarker] = process.argv.slice(1);
if (signalMarker) {
  const {writeFileSync} = require('node:fs');
  process.on('SIGTERM', () => writeFileSync(signalMarker, 'SIGTERM'));
  setTimeout(() => {
    writeFileSync(signalMarker, 'fallback exit');
    process.exit(3);
  }, 2000);
}
if (mode === 'no-logs') process.exit(0);
const params = [{
  address, topics: [topic], fromBlock: '0x11', toBlock: mode === 'wrong-range' ? '0x12' : '0x11',
}];
async function query() {
  const res = await fetch(url, {
    method: 'POST', body: JSON.stringify({jsonrpc:'2.0', id:1, method:'eth_getLogs', params}),
  });
  if (!res.ok || !Array.isArray((await res.json()).result)) process.exit(2);
}
(async () => {
  if (mode === 'duplicate') await Promise.all([query(), query()]);
  else await query();
})().catch(() => process.exit(2));
`;

function job(mode: string, signalMarker = '') {
  const readCandidates = vi.fn<(signal: AbortSignal) => Promise<unknown>>(async () => []);
  return {
    input,
    address,
    topic0: topic,
    readCandidates,
    verifier: process.execPath,
    prepareIndexer: (rpc: string) => ({
      file: process.execPath,
      args: ['-e', indexer, rpc, mode, address, topic, signalMarker],
    }),
    limits: { timeoutMs: 2_000, requests: 8, requestBytes: 4_096, packetBytes: 4_096, outputBytes: 4_096 },
  };
}

describe('bounded Base shadow', () => {
  it.each(['no-logs', 'wrong-range', 'duplicate'])('rejects %s and reads candidates at most once', async (mode) => {
    const attempt = job(mode);
    await expect(runBaseShadow(attempt)).rejects.toThrow('Base shadow job failed');
    expect(attempt.readCandidates).toHaveBeenCalledTimes(mode === 'duplicate' ? 1 : 0);
  });

  it.each([true, false])('uses the verifier acknowledgment only when it matches (%s)', async (matches) => {
    const directory = await mkdtemp(join(tmpdir(), 'base-shadow-'));
    try {
      const attempt = job('valid');
      attempt.verifier = join(directory, 'verify');
      await writeFile(
        attempt.verifier,
        `#!${process.execPath}
let text = '';
process.stdin.setEncoding('utf8').on('data', (chunk) => { text += chunk; }).on('end', () => {
  const packet = JSON.parse(text);
  console.log(JSON.stringify({ version: 1, block: packet.from, hash: packet.blocks[0].anchor.hash,
    matched: packet.candidates.length + ${matches ? 0 : 1} }));
});
`,
        { mode: 0o700 },
      );
      if (matches) {
        await expect(runBaseShadow(attempt)).resolves.toEqual({ version: 1, block: 17, hash, matched: 0 });
      } else {
        await expect(runBaseShadow(attempt)).rejects.toThrow('Base shadow job failed during proof verification');
      }
      expect(attempt.readCandidates).toHaveBeenCalledOnce();
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it('kills a stalled child at the deadline even when it intercepts SIGTERM', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'base-shadow-'));
    try {
      const marker = join(directory, 'signal');
      const attempt = job('stall', marker);
      attempt.readCandidates.mockReturnValue(new Promise(() => {}));
      attempt.limits.timeoutMs = 1_000;
      await expect(runBaseShadow(attempt)).rejects.toThrow('Base shadow job failed');
      expect(attempt.readCandidates).toHaveBeenCalledOnce();
      expect(attempt.readCandidates.mock.calls[0]?.[0].aborted).toBe(true);
      await expect(access(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
