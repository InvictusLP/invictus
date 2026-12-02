import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { isAbsolute } from 'node:path';
import type { BaseProofInput } from '@invictus/chains';
import { chainIdOf } from '@invictus/core';
import { baseShadowAck, baseShadowCandidate, baseShadowPacket } from '@invictus/schemas/internal';
import { z } from 'zod';

const baseChain = `0x${BigInt(chainIdOf('base').slice('eip155:'.length)).toString(16)}`;

const request = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.int().nonnegative()]),
  method: z.string(),
  params: z.array(z.unknown()).default([]),
});

const logFilter = z.strictObject({
  fromBlock: z.string(),
  toBlock: z.string(),
  address: z.unknown(),
  topics: z.array(z.unknown()).min(1).max(4),
});

function single(value: unknown, expected: string) {
  const item = Array.isArray(value) && value.length === 1 ? value[0] : value;
  return typeof item === 'string' && item.toLowerCase() === expected.toLowerCase();
}

async function readRequest(message: IncomingMessage, limit: number) {
  if (message.method !== 'POST' || message.url !== '/') throw new Error('Invalid shadow RPC route');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of message) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('Shadow RPC request exceeds byte limit');
    chunks.push(chunk);
  }
  return request.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

type Command = { file: string; args: string[]; cwd?: string };

function start(command: Command, signal: AbortSignal, maxBuffer: number, input?: string) {
  const { file, args, cwd } = command;
  if (!isAbsolute(file)) throw new Error('Shadow executable must have an absolute path');
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    let output: string | undefined;
    let inputFailed = false;
    const child = execFile(file, args, { cwd, killSignal: 'SIGKILL', env: {}, maxBuffer }, (error, stdout) => {
      if (!error) output = stdout;
    });
    // execFile's killSignal applies to its own limits. Its AbortSignal path uses spawn's default.
    const kill = () => child.kill('SIGKILL');
    signal.addEventListener('abort', kill, { once: true });
    child.once('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (code !== 0 || inputFailed || output === undefined) reject(new Error('Shadow executable failed'));
      else resolve(output);
    });
    child.stdin?.on('error', () => {
      inputFailed = true;
      kill();
    });
    child.stdin?.end(input);
  });
}

type Job = {
  input: BaseProofInput;
  address: string;
  topic0: string;
  readCandidates: (signal: AbortSignal) => Promise<unknown>;
  verifier: string;
  prepareIndexer: (rpc: string) => Command;
  limits: { timeoutMs: number; requests: number; requestBytes: number; packetBytes: number; outputBytes: number };
};

/**
 * Run one Base shadow block in an isolated job. The caller supplies a pinned command
 * configured to use this loopback only. The returned proof conveys RPC admission only.
 */
export async function runBaseShadow(job: Job) {
  const { input, limits, address, topic0 } = job;
  for (const limit of Object.values(limits)) {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 2_147_483_647)
      throw new Error('Invalid Base shadow budget');
  }

  const { number, hash, parentHash } = input.anchor;
  const skeleton = baseShadowPacket.parse({
    version: 1,
    from: number,
    to: number,
    parentHash,
    address,
    topic0,
    blocks: [input],
    candidates: [],
  });
  const tag = `0x${number.toString(16)}`;
  // The child uses this preview to start its bounded historical query. Proof is required for logs.
  const { transactions, ...header } = input.block;
  const preview = { ...header, number: tag, hash, parentHash, transactions: transactions.map(({ hash }) => hash) };
  const controller = new AbortController();
  const { signal } = controller;
  const deadline = setTimeout(() => controller.abort(), limits.timeoutMs);
  let requests = 0;
  let attempted = false;
  let admission: { ack: z.infer<typeof baseShadowAck>; sent: () => boolean } | undefined;
  let proof: Promise<string> | undefined;
  let failure: string | undefined;

  const server = createServer(async (req, res) => {
    let stage = 'RPC request';
    try {
      signal.throwIfAborted();
      if (++requests > limits.requests) throw new Error('Shadow RPC request budget exhausted');
      const { jsonrpc, id, method, params } = await readRequest(req, limits.requestBytes);
      signal.throwIfAborted();
      const reply = (body: object) => {
        signal.throwIfAborted();
        const response = JSON.stringify({ jsonrpc, id, ...body });
        if (Buffer.byteLength(response) > limits.packetBytes) throw new Error('Shadow response exceeds byte limit');
        res.setHeader('Content-Type', 'application/json');
        res.end(response);
      };

      if (method === 'eth_chainId' && params.length === 0) return reply({ result: baseChain });
      if (method === 'eth_blockNumber' && params.length === 0) return reply({ result: tag });
      if (method === 'zks_L1ChainId' && params.length === 0)
        return reply({ error: { code: -32601, message: 'Method unavailable' } });
      if (
        method === 'eth_getBlockByNumber' &&
        params.length === 2 &&
        params[1] === false &&
        (params[0] === tag || params[0] === 'latest')
      )
        return reply({ result: preview });

      if (method !== 'eth_getLogs' || attempted || params.length !== 1)
        throw new Error('Unexpected shadow RPC request');
      const filter = logFilter.parse(params[0]);
      if (
        filter.fromBlock !== tag ||
        filter.toBlock !== tag ||
        !single(filter.address, address) ||
        !single(filter.topics[0], topic0) ||
        !filter.topics.slice(1).every((topic) => topic === null)
      )
        throw new Error('Unexpected shadow log filter');
      attempted = true;
      stage = 'candidate read';
      const candidates = z.array(z.object(baseShadowCandidate.shape)).parse(await job.readCandidates(signal));
      signal.throwIfAborted();
      const packet = JSON.stringify({ ...skeleton, candidates });
      if (Buffer.byteLength(packet) > limits.packetBytes) throw new Error('Shadow packet exceeds byte limit');
      stage = 'proof verification';
      proof = start({ file: job.verifier, args: [String(limits.packetBytes)] }, signal, limits.outputBytes, packet);
      const ack = baseShadowAck.parse(JSON.parse(await proof));
      if (ack.block !== number || ack.hash.toLowerCase() !== hash.toLowerCase() || ack.matched !== candidates.length)
        throw new Error('Shadow proof acknowledgment mismatch');
      if (res.destroyed) throw new Error('Shadow RPC disconnected before proof');
      reply({ result: candidates });
      admission = { ack, sent: () => res.writableFinished };
    } catch {
      if (!signal.aborted) failure = stage;
      controller.abort();
      res.destroy();
    }
  });
  server.maxConnections = limits.requests;
  server.on('clientError', (_error, socket) => {
    controller.abort();
    socket.destroy();
  });

  try {
    await once(server.listen(0, '127.0.0.1'), 'listening', { signal });
    const socket = server.address();
    if (!socket || typeof socket === 'string') throw new Error('Shadow RPC did not bind');
    const command = job.prepareIndexer(`http://127.0.0.1:${socket.port}`);
    await start(command, signal, limits.outputBytes);
    if (signal.aborted || !admission?.sent()) throw new Error('Base shadow proof was not admitted');
    return admission.ack;
  } catch {
    throw new Error(failure ? `Base shadow job failed during ${failure}` : 'Base shadow job failed');
  } finally {
    controller.abort();
    clearTimeout(deadline);
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await proof?.catch(() => {});
    await closed;
  }
}
