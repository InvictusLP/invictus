import fc from 'fast-check';
import { encodeAbiParameters, encodeFunctionData, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from './call.ts';
import { MULTICALL_SELECTOR, selfMulticall } from './multicall.ts';
import { type ContractEntry, createRegistry } from './registry.ts';
import { decodeCalls } from './tree.ts';

const CHAIN = 'eip155:1';
const MANAGER = '0x00000000000000000000000000000000000000a1' as Hex;
const OTHER = '0x00000000000000000000000000000000000000b2' as Hex;
const abi = parseAbi(['function collect(uint256 tokenId, address recipient)', 'function burn(uint256 tokenId)']);
const COLLECT = encodeFunctionData({ abi, functionName: 'collect', args: [1n, OTHER] }).slice(0, 10) as Hex;
const BURN = encodeFunctionData({ abi, functionName: 'burn', args: [1n] }).slice(0, 10) as Hex;

const manager: ContractEntry = {
  chain: CHAIN,
  address: MANAGER,
  name: 'manager',
  selectors: {
    [COLLECT]: { kind: 'leaf', name: 'collect', decode: (data) => ({ id: BigInt(`0x${data.slice(10, 74)}`) }) },
    [BURN]: {
      kind: 'leaf',
      name: 'burn',
      decode: (data) => {
        if (data.length !== 10 + 64) throw new Error('bad length');
        return { id: BigInt(`0x${data.slice(10, 74)}`) };
      },
    },
    [MULTICALL_SELECTOR]: selfMulticall,
  },
};
const registry = createRegistry([manager]);

const burn = (id: bigint): Call => ({
  to: MANAGER,
  data: encodeFunctionData({ abi, functionName: 'burn', args: [id] }),
  value: 0n,
});
const multicall = (inner: readonly Call[]): Call => ({
  to: MANAGER,
  data: `${MULTICALL_SELECTOR}${encodeAbiParameters([{ type: 'bytes[]' }], [inner.map((call) => call.data)]).slice(2)}` as Hex,
  value: 0n,
});

describe('decodeCalls', () => {
  it('decodes a registered leaf to its arguments', () => {
    const result = decodeCalls(registry, CHAIN, [burn(7n)]);
    expect(result).toEqual({
      ok: true,
      leaves: [{ chain: CHAIN, to: MANAGER, selector: BURN, name: 'burn', args: { id: 7n }, value: 0n, path: [0] }],
    });
  });

  it('unwraps a multicall into its calls, in order, with their paths', () => {
    const result = decodeCalls(registry, CHAIN, [multicall([burn(1n), multicall([burn(2n), burn(3n)])])]);
    expect(result.ok && result.leaves.map((leaf) => [leaf.path, (leaf.args as { id: bigint }).id])).toEqual([
      [[0, 0], 1n],
      [[0, 1, 0], 2n],
      [[0, 1, 1], 3n],
    ]);
  });

  it('equals a linear flattening of the tree it was built from, for any nesting', () => {
    type Tree = bigint | Tree[];
    const tree: fc.Arbitrary<Tree[]> = fc.letrec<{ node: Tree; list: Tree[] }>((tie) => ({
      node: fc.oneof({ depthSize: 'small', maxDepth: 3 }, fc.bigInt({ min: 0n, max: 1_000n }), tie('list')),
      list: fc.array(tie('node'), { minLength: 1, maxLength: 4 }),
    })).list;
    const build = (node: Tree): Call => (typeof node === 'bigint' ? burn(node) : multicall(node.map(build)));
    const flatten = (nodes: Tree[]): bigint[] =>
      nodes.flatMap((node) => (typeof node === 'bigint' ? [node] : flatten(node)));
    fc.assert(
      fc.property(tree, (nodes) => {
        const result = decodeCalls(registry, CHAIN, nodes.map(build), { maxDepth: 8, maxCalls: 10_000 });
        expect(result.ok && result.leaves.map((leaf) => (leaf.args as { id: bigint }).id)).toEqual(flatten(nodes));
      }),
    );
  });

  it('refuses a call to a contract that is not registered, at any depth, and says where', () => {
    const stranger: Call = { ...burn(1n), to: OTHER };
    expect(decodeCalls(registry, CHAIN, [stranger])).toEqual({
      ok: false,
      refusal: { reason: 'unknown-target', path: [0] },
    });
    expect(decodeCalls(registry, 'eip155:2', [burn(1n)])).toEqual({
      ok: false,
      refusal: { reason: 'unknown-target', path: [0] },
    });
    // A registered wrapper cannot smuggle a call to another target: its inner calls go to its own address.
    const result = decodeCalls(registry, CHAIN, [burn(1n), multicall([burn(2n)]), stranger]);
    expect(result).toEqual({ ok: false, refusal: { reason: 'unknown-target', path: [2] } });
  });

  it('refuses a function the entry does not list, and calldata that is not a selector', () => {
    const unknown: Call = { to: MANAGER, data: '0xdeadbeef', value: 0n };
    expect(decodeCalls(registry, CHAIN, [unknown])).toEqual({
      ok: false,
      refusal: { reason: 'unknown-selector', path: [0] },
    });
    for (const data of ['0x', '0x1234', '0xzzzzzzzz', `${BURN}0`] as Hex[])
      expect(decodeCalls(registry, CHAIN, [{ to: MANAGER, data, value: 0n }])).toMatchObject({
        ok: false,
        refusal: { reason: 'undecodable' },
      });
    // A selector that is a property of every object is still unknown.
    expect(decodeCalls(registry, CHAIN, [{ to: MANAGER, data: '0x00000000', value: 0n }])).toMatchObject({ ok: false });
  });

  it('refuses calldata whose arguments do not decode, and a wrapper whose items do not decode', () => {
    const short: Call = { to: MANAGER, data: `${BURN}00`, value: 0n };
    expect(decodeCalls(registry, CHAIN, [short])).toEqual({ ok: false, refusal: { reason: 'undecodable', path: [0] } });
    const broken: Call = { to: MANAGER, data: `${MULTICALL_SELECTOR}00` as Hex, value: 0n };
    expect(decodeCalls(registry, CHAIN, [broken])).toEqual({
      ok: false,
      refusal: { reason: 'undecodable', path: [0] },
    });
    expect(decodeCalls(registry, CHAIN, [multicall([short])])).toEqual({
      ok: false,
      refusal: { reason: 'undecodable', path: [0, 0] },
    });
  });

  it('refuses a wrapper sent with native value, whose value no leaf would carry', () => {
    const funded: Call = { ...multicall([burn(1n)]), value: 1n };
    expect(decodeCalls(registry, CHAIN, [burn(0n), funded])).toEqual({
      ok: false,
      refusal: { reason: 'wrapper-value', path: [1] },
    });
  });

  it('checks the declared child count before reading missing array slots', () => {
    const word = (value: bigint) => value.toString(16).padStart(64, '0');
    const data = `${MULTICALL_SELECTOR}${word(32n)}${word(1_000_000n)}` as Hex;
    expect(decodeCalls(registry, CHAIN, [{ to: MANAGER, data, value: 0n }])).toEqual({
      ok: false,
      refusal: { reason: 'too-many-calls', path: [0] },
    });
    // The remaining budget includes previously visited roots and the wrapper itself.
    expect(
      decodeCalls(registry, CHAIN, [burn(1n), multicall([burn(2n), burn(3n)])], {
        maxCalls: 3,
        maxDepth: 4,
      }),
    ).toEqual({ ok: false, refusal: { reason: 'too-many-calls', path: [1] } });
  });

  it('charges every aliased body before expansion, and agrees with a naive flattening within budget', () => {
    const word = (value: number) => value.toString(16).padStart(64, '0');
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20 }), (count) => {
        const leaf = burn(7n);
        const body = leaf.data.slice(2).padEnd(128, '0');
        const data =
          `${MULTICALL_SELECTOR}${word(32)}${word(count)}${word(count * 32).repeat(count)}${word(36)}${body}` as Hex;
        const call: Call = { to: MANAGER, data, value: 0n };
        const rootBytes = (data.length - 2) / 2;
        // The encoded input fits; repeated references exceed the materialization budget.
        expect(
          decodeCalls(registry, CHAIN, [call], {
            maxDepth: 4,
            maxCalls: 64,
            maxDecodedBytes: rootBytes + count * 36 - 1,
          }),
        ).toEqual({ ok: false, refusal: { reason: 'too-many-bytes', path: [0] } });
        const decoded = decodeCalls(registry, CHAIN, [call], {
          maxDepth: 4,
          maxCalls: 64,
          maxDecodedBytes: rootBytes + 2 * count * 36,
        });
        expect(decoded.ok && decoded.leaves.map((item) => item.args)).toEqual(
          Array.from({ length: count }, () => ({ id: 7n })),
        );
      }),
    );
  });

  it('shares the byte budget across roots and nested wrappers', () => {
    const leaf = burn(1n);
    expect(
      decodeCalls(registry, CHAIN, [leaf, leaf], {
        maxDepth: 4,
        maxCalls: 64,
        maxDecodedBytes: 71,
      }),
    ).toEqual({ ok: false, refusal: { reason: 'too-many-bytes', path: [1] } });
    const inner = multicall([leaf]);
    const outer = multicall([inner]);
    const bytes = (call: Call) => (call.data.length - 2) / 2;
    expect(
      decodeCalls(registry, CHAIN, [outer], {
        maxDepth: 4,
        maxCalls: 64,
        maxDecodedBytes: bytes(outer) + 2 * bytes(inner) + 35,
      }),
    ).toEqual({ ok: false, refusal: { reason: 'too-many-bytes', path: [0, 0] } });
  });

  it('refuses a tree nested or wide past its limits, without reading the rest', () => {
    const deep = multicall([multicall([multicall([burn(1n)])])]);
    expect(decodeCalls(registry, CHAIN, [deep], { maxDepth: 2, maxCalls: 64 })).toMatchObject({
      ok: false,
      refusal: { reason: 'too-deep' },
    });
    expect(decodeCalls(registry, CHAIN, [deep], { maxDepth: 3, maxCalls: 64 }).ok).toBe(true);
    const wide = Array.from({ length: 5 }, (_, i) => burn(BigInt(i)));
    expect(decodeCalls(registry, CHAIN, wide, { maxDepth: 4, maxCalls: 4 })).toEqual({
      ok: false,
      refusal: { reason: 'too-many-calls', path: [4] },
    });
  });
});

describe('createRegistry', () => {
  it('finds a contract by chain and address in any case, and refuses the same contract twice', () => {
    expect(registry.contract(CHAIN, MANAGER.toUpperCase().replace('0X', '0x') as Hex)?.name).toBe('manager');
    expect(() => createRegistry([manager, manager])).toThrow('registered twice');
  });
});
