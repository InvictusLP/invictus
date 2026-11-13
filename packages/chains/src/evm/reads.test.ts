import { decodeFunctionData, encodeAbiParameters, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import { createFakeFetch, createManualClock, result, rpcError } from '../../tests/index.ts';
import { ChainError } from '../errors.ts';
import { ethereum } from '../registry/ethereum.ts';
import { createTransport } from '../transport/index.ts';
import { defaultTransportSettings } from '../transport/settings.ts';
import { bloomBits, bloomHas } from './bloom.ts';
import { readHead, readHeaderAt, readSafe } from './head.ts';
import { createHeaderRing, type HeaderRing } from './headers.ts';
import { getLogs, getLogsWithHeaders, MAX_TOPIC_VALUES, validateLogs } from './logs.ts';
import { type Member, multicall } from './multicall.ts';
import { parseTokenMetadata, readTokenMetadata } from './token-metadata.ts';

const h = (c: string) => `0x${c.repeat(64)}`;
const TOPIC = h('a');
const log = (block: number, blockHash = h('1')) => ({
  address: `0x${'b'.repeat(40)}`,
  topics: [TOPIC],
  data: '0x',
  blockNumber: `0x${block.toString(16)}`,
  blockHash,
  transactionHash: h('2'),
  transactionIndex: '0x0',
  logIndex: '0x0',
});
const query = { fromBlock: 10, toBlock: 20, topics: [TOPIC] };

function ringWith(...headers: Array<[number, string]>) {
  const ring = createHeaderRing();
  for (const [number, hash] of headers)
    ring.add({ number, hash, parentHash: h('0'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: 1 });
  return ring;
}

describe('validateLogs (C4: an answer past the head or from another fork)', () => {
  it('accepts logs in range', () => {
    expect(() => validateLogs([log(12)], query, ringWith([12, h('1')], [20, h('9')]))).not.toThrow();
  });
  it.each<[string, unknown, HeaderRing, string[]?]>([
    ['outside the range', [log(9)], ringWith()],
    ['past the head', [log(15)], ringWith([14, h('9')])],
    ['a hash that differs from the header', [log(12, h('3'))], ringWith([12, h('1')], [20, h('9')])],
    ['a removed log', [{ ...log(12), removed: true }], ringWith()],
    ['a topic0 not asked for', [{ ...log(12), topics: [h('c')] }], ringWith()],
    ['not an array', {}, ringWith()],
    ['a block whose header is not known', [log(12)], ringWith([20, h('9')])],
    ['a null block number', [{ ...log(12), blockNumber: null }], ringWith([20, h('9')])],
    ['an empty block number', [{ ...log(12), blockNumber: '' }], ringWith([20, h('9')])],
    ['a decimal block number', [{ ...log(12), blockNumber: '12' }], ringWith([12, h('1')], [20, h('9')])],
    [
      'a missing transaction index',
      [{ ...log(12), transactionIndex: undefined }],
      ringWith([12, h('1')], [20, h('9')]),
    ],
    ['a missing log index', [{ ...log(12), logIndex: undefined }], ringWith([12, h('1')], [20, h('9')])],
    ['a log of another address', [log(12)], ringWith([12, h('1')], [20, h('9')]), [`0x${'c'.repeat(40)}`]],
  ])('refuses %s', (_name, logs, ring, address) => {
    expect(() => validateLogs(logs, { ...query, ...(address && { address }) }, ring)).toThrowError(
      expect.objectContaining({ kind: 'invalid' }),
    );
  });
});

const endpoint = (id: string, tier: 'primary' | 'secondary') => ({ id, tier, url: `https://${id}.example.test/k` });
function setup(answer: Parameters<typeof createFakeFetch>[0]) {
  const { fetch, calls } = createFakeFetch(answer);
  const transport = createTransport({
    spec: ethereum,
    endpoints: [endpoint('a', 'primary'), endpoint('b', 'secondary')],
    settings: defaultTransportSettings,
    clock: createManualClock(),
    fetch,
    log: { warn: () => {} },
  });
  return { transport, calls };
}

describe('indexed topic filters', () => {
  const wallet = h('c');
  const other = h('d');
  const owned = (topic1: string) => ({ ...log(12), topics: [TOPIC, topic1] });
  const filtered = { ...query, indexed: [[wallet, other], null, [wallet]] };

  it('accepts a log whose topics are among the values asked for', () => {
    const ring = ringWith([12, h('1')], [20, h('9')]);
    const answer = { ...log(12), topics: [TOPIC, other, h('e'), wallet] };
    expect(() => validateLogs([answer], filtered, ring)).not.toThrow();
  });

  it.each([
    ['a topic that was not asked for', { ...log(12), topics: [TOPIC, h('f'), h('e'), wallet] }],
    ['a log that lacks a filtered topic', owned(wallet)],
  ])('refuses %s', (_name, answer) => {
    expect(() => validateLogs([answer], filtered, ringWith([12, h('1')], [20, h('9')]))).toThrowError(
      expect.objectContaining({ kind: 'invalid' }),
    );
  });

  it('sends the filter as topics with OR lists and no trailing nulls', async () => {
    const { transport, calls } = setup(() => result([]));
    await getLogs(transport, 'live', { ...query, indexed: [null, [wallet], null] }, ringWith([20, h('9')]));
    expect(calls[0]?.params).toEqual([{ fromBlock: '0xa', toBlock: '0x14', topics: [[TOPIC], null, [wallet]] }]);
  });

  it('refuses a filter out of bounds before any call', async () => {
    const { transport, calls } = setup(() => result([]));
    const ring = ringWith([20, h('9')]);
    const many = Array.from({ length: 33 }, (_, i) => `0x${i.toString(16).padStart(64, '0')}`);
    for (const indexed of [[many], [[]], [[wallet], [wallet], [wallet], [wallet]], [['0x12']]]) {
      await expect(getLogs(transport, 'live', { ...query, indexed }, ring)).rejects.toThrow(RangeError);
    }
    expect(calls).toEqual([]);
    expect(MAX_TOPIC_VALUES).toBe(32);
  });
});

describe('getLogs and readHead', () => {
  it('refuses a foreign block hash, counts it and takes the next endpoint', async () => {
    const ring = ringWith([12, h('1')], [20, h('9')]);
    const { transport } = setup((c) => (c.url.includes('//a.') ? result([log(12, h('3'))]) : result([log(12)])));
    const logs = await getLogs(transport, 'live', query, ring);
    expect(logs).toHaveLength(1);
    expect(transport.stats().a?.invalid).toBe(1);
  });

  it('reads one block by its hash and refuses a log of another block', async () => {
    const ring = ringWith([12, h('1')], [20, h('9')]);
    const { transport, calls } = setup(() => result([log(12)]));
    const byHash = { ...query, fromBlock: 12, toBlock: 12, blockHash: h('1') };
    expect(await getLogs(transport, 'live', byHash, ring)).toHaveLength(1);
    expect(calls[0]?.params).toEqual([{ blockHash: h('1'), topics: [[TOPIC]] }]);
    expect(() => validateLogs([log(12, h('1'))], { ...byHash, blockHash: h('5') }, ring)).toThrow();
  });

  it('reads the header of a block and refuses one for another block', async () => {
    const ring = createHeaderRing();
    const header = (number: string) =>
      result({ number, hash: h('4'), parentHash: h('0'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: '0x5' });
    const ok = setup(() => header('0x2a'));
    expect(await readHeaderAt(ok.transport, 'live', 42, ring)).toMatchObject({ number: 42, timestamp: 5 });
    expect(ok.calls[0]?.params).toEqual(['0x2a', false]);
    const wrong = setup(() => header('0x2b'));
    await expect(readHeaderAt(wrong.transport, 'live', 42, createHeaderRing())).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('refuses a header that names no parent', async () => {
    const { transport } = setup(() =>
      result({ number: '0x2a', hash: h('4'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: '0x5' }),
    );
    await expect(readHeaderAt(transport, 'live', 42, createHeaderRing())).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('reads the safe block by its tag', async () => {
    const { transport, calls } = setup(() =>
      result({ number: '0x10', hash: h('4'), parentHash: h('0'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: '0x5' }),
    );
    expect((await readSafe(transport, 'live', createHeaderRing())).number).toBe(16);
    expect(calls[0]?.params).toEqual(['safe', false]);
  });

  it('asks once for the whole range', async () => {
    const { transport, calls } = setup(() => result([]));
    await getLogs(transport, 'live', query, createHeaderRing());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toEqual([{ fromBlock: '0xa', toBlock: '0x14', topics: [[TOPIC]] }]);
  });

  it.each(['', '42', '0x', '0x01', null])('refuses a header whose number is %j', async (number) => {
    const { transport } = setup(() =>
      result({ number, hash: h('4'), parentHash: h('0'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: '0x1' }),
    );
    await expect(readHead(transport, 'live', createHeaderRing())).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('keeps the head header in the ring', async () => {
    const ring = createHeaderRing();
    const { transport } = setup(() =>
      result({ number: '0x2a', hash: h('4'), parentHash: h('0'), logsBloom: `0x${'0'.repeat(512)}`, timestamp: '0x1' }),
    );
    expect((await readHead(transport, 'live', ring)).number).toBe(42);
    expect(ring.head()).toBe(42);
  });

  it('evicts by insertion order: a head read ahead leaves before the range read after it', () => {
    const ring = createHeaderRing(3);
    for (const n of [1000, 1, 2, 3])
      ring.add({ number: n, hash: h('1'), parentHash: h('0'), logsBloom: '0x', timestamp: 1 });
    expect([1, 2, 3].map((n) => ring.get(n)?.number)).toEqual([1, 2, 3]);
    expect(ring.get(1000)).toBeUndefined();
    expect(ring.head()).toBe(1000);
  });

  it('evicts the oldest header past the ring size', () => {
    const ring = createHeaderRing(2);
    for (const n of [1, 2, 3]) ring.add({ number: n, hash: h('1'), parentHash: h('0'), logsBloom: '0x', timestamp: 1 });
    expect([ring.get(1), ring.get(3)].map(Boolean)).toEqual([false, true]);
  });
});

describe('bloom', () => {
  it('refuses a malformed bloom or hash rather than answering no', () => {
    expect(() => bloomHas('0x', [1])).toThrow();
    expect(() => bloomBits('0x12')).toThrow();
  });

  it('finds the bits it was built from and nothing in an empty bloom', () => {
    const hash = `0x${'0123456789abcdef'.repeat(4)}`;
    const bits = bloomBits(hash);
    const bytes = new Uint8Array(256);
    for (const bit of bits) bytes[255 - (bit >> 3)] = (bytes[255 - (bit >> 3)] ?? 0) | (1 << (bit & 7));
    const bloom = `0x${Buffer.from(bytes).toString('hex')}`;
    expect(bloomHas(bloom, bits)).toBe(true);
    expect(bloomHas(`0x${'0'.repeat(512)}`, bits)).toBe(false);
  });
});

const abi = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'function aggregate3(Call3[] calls) payable returns ((bool success, bytes returnData)[])',
]);
const limits = { gasPerMember: 100_000, maxReturnBytes: 1024, maxMembers: 100 };
const members = (n: number): Member[] =>
  Array.from({ length: n }, (_, i) => ({ target: `0x${i.toString(16).padStart(40, '0')}`, callData: '0x' }));
const encodeResults = (rows: Array<{ success: boolean; returnData: `0x${string}` }>) =>
  encodeAbiParameters(
    [
      {
        type: 'tuple[]',
        components: [
          { type: 'bool', name: 'success' },
          { type: 'bytes', name: 'returnData' },
        ],
      },
    ],
    [rows],
  );

describe('multicall', () => {
  it('reads at the given block, also in the halves of a split group', async () => {
    const { transport, calls } = setup((c) => {
      const [{ data }] = c.params as [{ data: `0x${string}` }];
      return result(encodeResults(decodeArgs(data).map(() => ({ success: true, returnData: '0x01' as const }))));
    });
    await multicall(transport, 'live', members(3), { ...limits, maxMembers: 2 }, 255);
    expect(calls.length).toBe(2);
    expect(calls.map((call) => (call.params as unknown[])[1])).toEqual(['0xff', '0xff']);
    await multicall(transport, 'live', members(1), limits);
    expect(calls.map((call) => (call.params as unknown[])[1]).at(-1)).toBe('latest');
  });

  it('fails a member that returns more than the cap, alone', async () => {
    const big = `0x${'ab'.repeat(1_000_000)}` as const; // 1 MB
    const { transport } = setup(() =>
      result(
        encodeResults([
          { success: true, returnData: '0x01' },
          { success: true, returnData: big },
          { success: false, returnData: '0x' },
        ]),
      ),
    );
    const out = await multicall(transport, 'live', members(3), limits);
    expect(out.map((r) => r.ok)).toEqual([true, false, false]);
  });

  it('isolates a member that burns the gas by halving the group', async () => {
    const burner = members(5)[3]?.target;
    const { transport, calls } = setup((c) => {
      const [{ data }] = c.params as [{ data: `0x${string}` }];
      const args = decodeArgs(data);
      if (args.some((m) => m.target === burner) && args.length > 1) return rpcError(-32000, 'out of gas');
      if (args.length === 1 && args[0]?.target === burner) return rpcError(-32000, 'out of gas');
      return result(encodeResults(args.map(() => ({ success: true, returnData: '0x01' as const }))));
    });
    const out = await multicall(transport, 'live', members(5), limits);
    expect(out.map((r) => r.ok)).toEqual([true, true, true, false, true]);
    expect(calls.length).toBeLessThan(12);
    expect(calls[0]?.params[0]).toMatchObject({ gas: `0x${(5 * limits.gasPerMember).toString(16)}` });
  });

  it('fails over from an answer that does not decode and counts it', async () => {
    const { transport } = setup((c) =>
      c.url.includes('//a.') ? result('0x1234') : result(encodeResults([{ success: true, returnData: '0x01' }])),
    );
    const out = await multicall(transport, 'live', members(1), limits);
    expect(out.map((r) => r.ok)).toEqual([true]);
    expect(transport.stats().a?.invalid).toBe(1);
  });

  it.each([
    'aliased bytes',
    'huge count',
    'huge offset',
    'huge bytes offset',
    'huge length',
    'truncated bytes',
    'invalid hex',
  ])('fails over before decoding %s', async (attack) => {
    const word = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0');
    const replace = (data: string, offset: number, value: bigint | number) =>
      data.slice(0, 2 + offset * 2) + word(value) + data.slice(2 + (offset + 32) * 2);
    const count = 20;
    const good = encodeResults(Array.from({ length: count }, () => ({ success: true, returnData: '0x01' })));
    let bad: string = good;
    if (attack === 'aliased bytes') {
      // All entries point to one tuple containing 4096 bytes. Its expansion exceeds the encoded body.
      bad = `0x${word(32)}${word(count)}${word(count * 32).repeat(count)}${word(1)}${word(64)}${word(4096)}${'ab'.repeat(4096)}`;
    } else if (attack === 'huge count') bad = replace(good, 32, 2n ** 255n);
    else if (attack === 'huge offset') bad = replace(good, 64, 2n ** 255n);
    else if (attack === 'huge bytes offset') bad = replace(good, 64 + count * 32 + 32, 2n ** 255n);
    else if (attack === 'huge length') bad = replace(good, 64 + count * 32 + 64, 2n ** 255n);
    else if (attack === 'truncated bytes') bad = good.slice(0, -64);
    else bad = `${good.slice(0, -1)}z`;
    const { transport, calls } = setup((c) => result(c.url.includes('//a.') ? bad : good));
    expect(await multicall(transport, 'live', members(count), limits)).toEqual(
      Array.from({ length: count }, () => ({ ok: true, data: '0x01' })),
    );
    expect(transport.stats().a?.invalid).toBe(1);
    expect(calls).toHaveLength(2);
  });

  it('halves a group whose answer is over the response cap', async () => {
    const settings = { ...defaultTransportSettings, maxResponseBytes: 4096 };
    const { fetch } = createFakeFetch((c) => {
      const [{ data }] = c.params as [{ data: `0x${string}` }];
      const args = decodeArgs(data);
      const rows = args.map(() => ({ success: true, returnData: `0x${'ab'.repeat(1500)}` as const }));
      return result(encodeResults(rows));
    });
    const transport = createTransport({
      spec: ethereum,
      endpoints: [endpoint('a', 'primary')],
      settings,
      clock: createManualClock(),
      fetch,
      log: { warn: () => {} },
    });
    const out = await multicall(transport, 'live', members(4), { ...limits, maxReturnBytes: 2000 });
    expect(out.map((r) => r.ok)).toEqual([true, true, true, true]);
  });

  it('does not treat an outage as a failed member', async () => {
    const { transport } = setup(() => ({ status: 500 }));
    await expect(multicall(transport, 'live', members(2), limits)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('refuses a maxMembers below one rather than recursing', async () => {
    const { transport } = setup(() => result('0x'));
    await expect(multicall(transport, 'live', members(1), { ...limits, maxMembers: 0 })).rejects.toThrow(RangeError);
  });

  it('splits a group larger than maxMembers', async () => {
    const { transport, calls } = setup((c) => {
      const [{ data }] = c.params as [{ data: `0x${string}` }];
      return result(encodeResults(decodeArgs(data).map(() => ({ success: true, returnData: '0x' as const }))));
    });
    const out = await multicall(transport, 'live', members(5), { ...limits, maxMembers: 2 });
    expect(out).toHaveLength(5);
    expect(calls).toHaveLength(3);
  });
});

function decodeArgs(data: `0x${string}`) {
  const { args } = decodeFunctionData({ abi, data });
  return (args[0] as ReadonlyArray<{ target: string }>) ?? [];
}

describe('the header ring', () => {
  it('forgets the headers from a block up and moves its head down', () => {
    const ring = createHeaderRing();
    for (const n of [1, 2, 3, 4])
      ring.add({ number: n, hash: h('1'), parentHash: h('0'), logsBloom: '0x', timestamp: 1 });
    ring.forgetFrom(3);
    expect([ring.get(2)?.number, ring.get(3), ring.get(4), ring.head()]).toEqual([2, undefined, undefined, 2]);
    ring.forgetFrom(0);
    expect(ring.head()).toBeUndefined();
  });
});

describe('getLogsWithHeaders', () => {
  const header = (number: number, hash: string, timestamp = number * 2) => ({
    number,
    hash,
    parentHash: h('0'),
    logsBloom: `0x${'0'.repeat(512)}`,
    timestamp,
  });

  it('reads one header for each block that holds a log, with the logs checked against them', async () => {
    const ring = createHeaderRing();
    const { transport } = setup(() => result([log(12), log(12), log(15)]));
    const reads: number[] = [];
    const answer = await getLogsWithHeaders(
      transport,
      'backfill',
      query,
      ring,
      async (block) => {
        reads.push(block);
        ring.add(header(block, h('1')));
        return header(block, h('1'));
      },
      4,
    );
    expect(answer.logs).toHaveLength(3);
    expect(reads.sort()).toEqual([12, 15]);
    expect([...answer.headers.keys()].sort()).toEqual([12, 15]);
    expect(answer.headers.get(15)?.timestamp).toBe(30);
  });

  it("refuses a log whose block hash is not its header's", async () => {
    const { transport } = setup(() => result([log(12, h('3'))]));
    await expect(
      getLogsWithHeaders(transport, 'backfill', query, createHeaderRing(), async (block) => header(block, h('1')), 2),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });

  it("refuses a header that differs from the ring's own, and leaves the ring's header in place", async () => {
    const ring = ringWith([12, h('1')]);
    const { transport } = setup(() => result([log(12, h('3'))]));
    await expect(
      getLogsWithHeaders(
        transport,
        'backfill',
        query,
        ring,
        async (block) => {
          ring.add(header(block, h('3')));
          return header(block, h('3'));
        },
        2,
      ),
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(ring.get(12)?.hash).toBe(h('1'));
  });

  it('refuses a log of a block past the head the ring knows', async () => {
    const ring = ringWith([11, h('9')]);
    const { transport } = setup(() => result([log(12)]));
    await expect(
      getLogsWithHeaders(
        transport,
        'backfill',
        query,
        ring,
        async (block) => {
          // Reading the header moves the ring's head to the block, as the real reader does.
          ring.add(header(block, h('1')));
          return header(block, h('1'));
        },
        2,
      ),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('stops reading headers once one read has failed', async () => {
    const { transport } = setup(() => result([12, 13, 14, 15, 16, 17].map((block) => log(block))));
    const reads: number[] = [];
    await expect(
      getLogsWithHeaders(
        transport,
        'backfill',
        query,
        createHeaderRing(),
        async (block) => {
          reads.push(block);
          throw new ChainError('unavailable', 'node down');
        },
        1,
      ),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(reads).toEqual([12]);
  });

  it('reads no header for no logs', async () => {
    const { transport } = setup(() => result([]));
    const reads: number[] = [];
    const answer = await getLogsWithHeaders(
      transport,
      'backfill',
      query,
      createHeaderRing(),
      async (block) => {
        reads.push(block);
        return header(block, h('1'));
      },
      2,
    );
    expect(answer.logs).toEqual([]);
    expect(reads).toEqual([]);
  });
});

describe('token metadata', () => {
  const str = (value: string) => ({ ok: true as const, data: encodeAbiParameters([{ type: 'string' }], [value]) });
  const word = (value: bigint) => ({ ok: true as const, data: encodeAbiParameters([{ type: 'uint256' }], [value]) });
  const bytes32 = (text: string) => ({
    ok: true as const,
    data: `0x${Buffer.from(text).toString('hex').padEnd(64, '0')}` as const,
  });
  const failed = { ok: false as const };

  it('reads the name and symbol as strings and the decimals as one byte', () => {
    expect(parseTokenMetadata([str('USD Coin'), str('USDC'), word(6n)])).toEqual({
      name: 'USD Coin',
      symbol: 'USDC',
      decimals: 6,
    });
  });

  it('reads the bytes32 an old token answers with, up to its first zero byte', () => {
    expect(parseTokenMetadata([bytes32('Maker'), bytes32('MKR'), word(18n)])).toEqual({
      name: 'Maker',
      symbol: 'MKR',
      decimals: 18,
    });
  });

  it('leaves out what is missing or unreadable, and never makes a zero of it', () => {
    expect(parseTokenMetadata([failed, failed, failed])).toEqual({});
    expect(parseTokenMetadata([str(''), str('x'.repeat(41)), word(256n)])).toEqual({});
    expect(parseTokenMetadata([str('bad\u0007name'), { ok: true, data: '0x1234' }, { ok: true, data: '0x' }])).toEqual(
      {},
    );
    expect(parseTokenMetadata([failed, str('ABC'), word(0n)])).toEqual({ symbol: 'ABC', decimals: 0 });
  });

  it('asks every token in one call, three members each, and answers in the order given', async () => {
    const { transport, calls } = setup((c) => {
      const [{ data }] = c.params as [{ data: `0x${string}` }];
      const answers = decodeArgs(data).map((_, i) => ({
        success: true,
        returnData: [
          encodeAbiParameters([{ type: 'string' }], [`Token ${Math.floor(i / 3)}`]),
          encodeAbiParameters([{ type: 'string' }], [`T${Math.floor(i / 3)}`]),
          encodeAbiParameters([{ type: 'uint256' }], [BigInt(6 + Math.floor(i / 3))]),
        ][i % 3] as `0x${string}`,
      }));
      return result(encodeResults(answers));
    });
    const out = await readTokenMetadata(transport, 'live', [`0x${'01'.repeat(20)}`, `0x${'02'.repeat(20)}`], limits);
    expect(calls.length).toBe(1);
    expect(out).toEqual([
      { name: 'Token 0', symbol: 'T0', decimals: 6 },
      { name: 'Token 1', symbol: 'T1', decimals: 7 },
    ]);
  });
});
