import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { BaseProofInput } from '@invictus/chains';
import { chainIdOf } from '@invictus/core';
import { uniswap } from '@invictus/protocols';
import { baseShadowCandidate } from '@invictus/schemas/internal';
import { type AbiEvent, toEventSelector } from 'viem';
import { z } from 'zod';
import { runBaseShadow } from '../src/chains/base/shadow.ts';

// The recorded proof and the exact Linux x86-64 rindexer artifact used for the shadow probe.
const fixture = new URL('../../../packages/chains/rust/tests/fixtures/base-64962255.jsonl', import.meta.url);
const blockNumber = 64_962_255;
const rindexerDigest = 'f7134741146ecff5b5486145b8bd48e41189e5f84aec6f3f81cdca876bca19b5';
const candidate = z.object(baseShadowCandidate.shape);

const cases = [
  {
    event: 'Transfer',
    address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    abi: uniswap.v2.abi.pair,
    decode: uniswap.v2.decode.pair,
    count: 20,
  },
  {
    event: 'Swap',
    address: '0x9331f571f79d1e186a095c93756b5680a43932ac',
    abi: uniswap.v3.abi.pool,
    decode: uniswap.v3.decode.pool,
    count: 2,
  },
  {
    event: 'Mint',
    address: '0x9331f571f79d1e186a095c93756b5680a43932ac',
    abi: uniswap.v3.abi.pool,
    decode: uniswap.v3.decode.pool,
    count: 0,
  },
];

async function verifyExecutable(path: string) {
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(path)) sha256.update(chunk);
  assert.equal(sha256.digest('hex'), rindexerDigest, 'rindexer executable differs from the recorded pin');
}

function loadFixture(): BaseProofInput {
  const recorded = JSON.parse(readFileSync(fixture, 'utf8'));
  assert.equal(BigInt(recorded.anchor.number), BigInt(blockNumber));
  return {
    anchor: { number: blockNumber, hash: recorded.anchor.hash, parentHash: recorded.anchor.parentHash },
    block: recorded.block,
    receipts: recorded.receipts,
  };
}

function manifest(rpc: string, address: string, event: string) {
  return `name: BaseShadowFixture
project_type: no-code
global:
  health_port: 0
networks:
  - name: base
    chain_id: ${chainIdOf('base').slice('eip155:'.length)}
    rpc: ${rpc}
    disable_logs_bloom_checks: true
    shared_tip_logs:
      enabled: false
storage:
  csv:
    enabled: true
    path: ./csv
contracts:
  - name: Fixture
    details:
      - network: base
        address: "${address}"
        start_block: "${blockNumber}"
        end_block: "${blockNumber}"
    abi: ./abi.json
    include_events:
      - ${event}
`;
}

async function verifyCase(
  cwd: string,
  rindexer: string,
  verifier: string,
  input: BaseProofInput,
  test: (typeof cases)[number],
  omitted: boolean,
) {
  mkdirSync(cwd);
  const event = test.abi.find((item): item is AbiEvent => item.type === 'event' && item.name === test.event);
  assert(event, 'committed ABI has no requested event');
  const topic0 = toEventSelector(event);
  const candidates = input.receipts
    .flatMap(({ logs }) => logs)
    .map((log) => candidate.parse(log))
    .filter((log) => log.address === test.address && log.topics[0] === topic0);
  assert.equal(candidates.length, test.count);

  const expectedRows = candidates.map((log) => {
    const decoded = test.decode(log);
    assert(decoded.ok && decoded.eventName === event.name, 'committed decoder rejected the recorded event');
    return [
      log.address,
      ...event.inputs.map(({ name, type }) => {
        const value = name && decoded.args[name];
        if (type === 'address') assert(typeof value === 'string');
        else if (type === 'int24') assert(Number.isSafeInteger(value));
        else assert(typeof value === 'bigint');
        return String(value).toLowerCase();
      }),
      log.transactionHash,
      blockNumber,
      log.blockHash,
      'base',
    ].join(',');
  });

  let reads = 0;
  writeFileSync(join(cwd, 'abi.json'), JSON.stringify([event]));
  const proof = runBaseShadow({
    input,
    address: test.address,
    topic0,
    readCandidates: async () => {
      reads++;
      return omitted ? candidates.slice(1) : candidates;
    },
    verifier,
    limits: { timeoutMs: 5_000, requests: 16, requestBytes: 16_384, packetBytes: 262_144, outputBytes: 65_536 },
    prepareIndexer(rpc) {
      writeFileSync(join(cwd, 'rindexer.yaml'), manifest(rpc, test.address, event.name));
      return { file: rindexer, args: ['start', '-p', cwd, 'indexer'], cwd };
    },
  });

  if (omitted) await assert.rejects(proof, { message: 'Base shadow job failed during proof verification' });
  else {
    assert.deepEqual(await proof, { version: 1, block: blockNumber, hash: input.anchor.hash, matched: test.count });
  }
  assert.equal(reads, 1);

  const files = readdirSync(cwd, { recursive: true, encoding: 'utf8' });
  const csv = files.filter((file) => file.endsWith('.csv'));
  const cursors = files.filter((file) => file.includes('/last-synced-blocks/') && file.endsWith('.txt'));
  assert(csv.length <= 1, 'unexpected CSV files');
  const rows = csv.flatMap((file) => {
    const [header, ...body] = readFileSync(join(cwd, file), 'utf8').trimEnd().split('\n');
    // The pinned no-code CSV header advertises two indices the rows omit.
    assert(header?.startsWith('contract_address,') && header.endsWith(',tx_index,log_index'), 'unexpected CSV header');
    return body;
  });
  if (omitted) {
    assert.equal(rows.length, 0);
    assert.equal(cursors.length, 0);
  } else {
    assert.equal(csv.length, 1);
    assert.equal(cursors.length, 1);
    assert.equal(readFileSync(join(cwd, cursors[0] ?? ''), 'utf8').trim(), String(blockNumber));
    assert.deepEqual(rows.map((row) => row.toLowerCase()).sort(), expectedRows.sort());
  }

  process.stdout.write(
    `${JSON.stringify({ event: event.name, omitted, reads, rows: rows.length, cursors: cursors.length })}\n`,
  );
}

const [rindexer, verifier, scratch, ...extra] = process.argv.slice(2);
if (!rindexer || !verifier || !scratch || extra.length || ![rindexer, verifier, scratch].every(isAbsolute)) {
  throw new Error('Usage: pnpm shadow-base <absolute rindexer> <absolute verifier> <absolute scratch directory>');
}
const interfaces = readFileSync('/proc/net/dev', 'utf8')
  .split('\n')
  .flatMap((line) => /^\s*([^:\s]+):/.exec(line)?.[1] ?? []);
assert.deepEqual(interfaces, ['lo'], 'Base fixture requires a network namespace with loopback only');
await verifyExecutable(rindexer);
const input = loadFixture();
const directory = mkdtempSync(join(scratch, 'base-shadow-'));
try {
  for (const test of cases) {
    await verifyCase(join(directory, test.event), rindexer, verifier, input, test, false);
    if (test.count > 0)
      await verifyCase(join(directory, `omitted-${test.event}`), rindexer, verifier, input, test, true);
  }
} finally {
  rmSync(directory, { recursive: true });
}
