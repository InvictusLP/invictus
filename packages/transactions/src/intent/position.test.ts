import fc from 'fast-check';
import { encodeAbiParameters, encodeFunctionData, getAddress, parseAbi } from 'viem';
import { describe, expect, it } from 'vitest';
import type { Call, Hex } from '../decode/call.ts';
import { erc20 } from '../decode/erc20.ts';
import { MULTICALL_SELECTOR } from '../decode/multicall.ts';
import { positionManager } from '../decode/position-manager.ts';
import { createRegistry } from '../decode/registry.ts';
import { decodeCalls } from '../decode/tree.ts';
import { type PositionStep, positionIntent } from './position.ts';

const CHAIN = 'eip155:8453';
const MANAGER = '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1' as Hex;
const WALLET = getAddress('0x7e57000000000000000000000000000000000c1c');
const OTHER = '0x00000000000000000000000000000000000000b2' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const T0 = '0x00000000000000000000000000000000000000c0' as Hex;
const T1 = '0x00000000000000000000000000000000000000c1' as Hex;
const T2 = '0x00000000000000000000000000000000000000c2' as Hex;

const abi = parseAbi([
  'struct Mint { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }',
  'struct Increase { uint256 tokenId; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; uint256 deadline; }',
  'struct Decrease { uint256 tokenId; uint128 liquidity; uint256 amount0Min; uint256 amount1Min; uint256 deadline; }',
  'struct Collect { uint256 tokenId; address recipient; uint128 amount0Max; uint128 amount1Max; }',
  'function mint(Mint params) payable',
  'function increaseLiquidity(Increase params) payable',
  'function decreaseLiquidity(Decrease params) payable',
  'function collect(Collect params) payable',
  'function burn(uint256 tokenId) payable',
  'function approve(address spender, uint256 amount)',
]);
const MAX = 2n ** 128n - 1n;

const call = (data: Hex, value = 0n): Call => ({ to: MANAGER, data, value });
const mint = (recipient: Hex): Call =>
  call(
    encodeFunctionData({
      abi,
      functionName: 'mint',
      args: [
        {
          token0: T0,
          token1: T1,
          fee: 500,
          tickLower: -10,
          tickUpper: 10,
          amount0Desired: 5n,
          amount1Desired: 6n,
          amount0Min: 4n,
          amount1Min: 3n,
          recipient,
          deadline: 1n,
        },
      ],
    }),
  );
const increase = (tokenId: bigint): Call =>
  call(
    encodeFunctionData({
      abi,
      functionName: 'increaseLiquidity',
      args: [{ tokenId, amount0Desired: 5n, amount1Desired: 6n, amount0Min: 4n, amount1Min: 3n, deadline: 1n }],
    }),
  );
const decrease = (tokenId: bigint, liquidity = 100n): Call =>
  call(
    encodeFunctionData({
      abi,
      functionName: 'decreaseLiquidity',
      args: [{ tokenId, liquidity, amount0Min: 1n, amount1Min: 2n, deadline: 1n }],
    }),
  );
const collect = (tokenId: bigint, recipient: Hex = WALLET): Call =>
  call(
    encodeFunctionData({
      abi,
      functionName: 'collect',
      args: [{ tokenId, recipient, amount0Max: MAX, amount1Max: MAX }],
    }),
  );
const approve = (token: Hex, amount: bigint, spender: Hex = MANAGER): Call => ({
  to: token,
  data: encodeFunctionData({ abi, functionName: 'approve', args: [spender, amount] }),
  value: 0n,
});
const burn = (tokenId: bigint): Call => call(encodeFunctionData({ abi, functionName: 'burn', args: [tokenId] }));
const multicall = (inner: readonly Call[]): Call =>
  call(
    `${MULTICALL_SELECTOR}${encodeAbiParameters([{ type: 'bytes[]' }], [inner.map((item) => item.data)]).slice(2)}` as Hex,
  );

const registry = createRegistry([
  positionManager(CHAIN, MANAGER, 'npm', 'fee'),
  erc20(CHAIN, T0, 'token0'),
  erc20(CHAIN, T1, 'token1'),
  erc20(CHAIN, T2, 'token2'),
]);
const roleOf = (chain: string, address: Hex) => {
  if (chain !== CHAIN) return undefined;
  if (address.toLowerCase() === MANAGER.toLowerCase()) return 'manager';
  return [T0, T1, T2].includes(address.toLowerCase() as Hex) ? 'token' : undefined;
};
// Every position of these tests is in the pool of T0 and T1.
const poolTokens = (chain: string, manager: Hex): readonly [Hex, Hex] | undefined =>
  chain === CHAIN && manager === MANAGER.toLowerCase() ? [T0, T1] : undefined;
const intent = (calls: readonly Call[], roles = roleOf, tokens = poolTokens) => {
  const decoded = decodeCalls(registry, CHAIN, calls);
  if (!decoded.ok) throw new Error(`not decoded: ${decoded.refusal.reason}`);
  return positionIntent(decoded.leaves, WALLET, roles, tokens);
};
const MAXED = { amount0Max: MAX, amount1Max: MAX } as const;
const manager = MANAGER.toLowerCase() as Hex;

describe('positionIntent', () => {
  it('reads a close from the multicall that makes it, and a decrease without the burn', () => {
    expect(intent([multicall([decrease(7n), collect(7n), burn(7n)])])).toEqual({
      ok: true,
      steps: [
        {
          manager,
          kind: 'close',
          tokenId: 7n,
          liquidity: 100n,
          amount0Min: 1n,
          amount1Min: 2n,
          deadline: 1n,
          ...MAXED,
        },
      ],
    });
    expect(intent([multicall([decrease(7n), collect(7n)])])).toEqual({
      ok: true,
      steps: [
        {
          manager,
          kind: 'decrease',
          tokenId: 7n,
          liquidity: 100n,
          amount0Min: 1n,
          amount1Min: 2n,
          deadline: 1n,
          ...MAXED,
        },
      ],
    });
  });

  it('reads a create, an add and a collect', () => {
    expect(
      intent([
        approve(T0, 5n),
        approve(T1, 6n),
        mint(WALLET),
        approve(T0, 5n),
        approve(T1, 6n),
        increase(3n),
        collect(3n),
      ]),
    ).toEqual({
      ok: true,
      steps: [
        {
          manager,
          kind: 'create',
          token0: getAddress(T0),
          token1: getAddress(T1),
          tickLower: -10,
          tickUpper: 10,
          amount0Desired: 5n,
          amount1Desired: 6n,
          amount0Min: 4n,
          amount1Min: 3n,
          deadline: 1n,
          fee: 500,
          tickSpacing: null,
          sqrtPriceX96: null,
        },
        {
          manager,
          kind: 'add',
          tokenId: 3n,
          amount0Desired: 5n,
          amount1Desired: 6n,
          amount0Min: 4n,
          amount1Min: 3n,
          deadline: 1n,
        },
        { manager, kind: 'collect', tokenId: 3n, ...MAXED },
      ],
    });
  });

  it('refuses to pay another address, the zero address included, naming the call', () => {
    for (const payee of [OTHER, ZERO]) {
      expect(intent([collect(2n, payee)])).toEqual({ ok: false, refusal: { reason: 'payee', path: [0] } });
      expect(intent([multicall([decrease(2n), collect(2n, payee)])])).toEqual({
        ok: false,
        refusal: { reason: 'payee', path: [0, 1] },
      });
    }
    expect(intent([mint(OTHER)])).toEqual({ ok: false, refusal: { reason: 'payee', path: [0] } });
  });

  it('refuses calls that are not an act: a decrease without its collect, another position, a lone burn', () => {
    for (const calls of [
      [decrease(1n)],
      [decrease(1n), collect(2n)],
      [decrease(1n), burn(1n)],
      [burn(1n)],
      [multicall([collect(1n), burn(1n)])],
    ])
      expect(intent(calls)).toMatchObject({ ok: false, refusal: { reason: 'unrecognised' } });
  });

  it('wants exact approvals to the manager before a create or an add, and none left over', () => {
    const refused = (calls: Call[], path: number[]) =>
      expect(intent(calls)).toEqual({ ok: false, refusal: { reason: 'approval', path } });
    refused([approve(T0, 5n), mint(WALLET)], [0]); // token1 is not approved
    refused([approve(T0, 2n ** 256n - 1n), approve(T1, 6n), mint(WALLET)], [0]); // not the exact amount
    refused([approve(T0, 5n, OTHER), approve(T1, 6n), mint(WALLET)], [0]); // another spender
    refused([approve(T0, 6n), approve(T1, 5n), mint(WALLET)], [0]); // each token its own amount
    refused([approve(T0, 5n), approve(T1, 6n), approve(T1, 6n), mint(WALLET)], [0]); // one too many
    refused([approve(T0, 5n), approve(T1, 6n), collect(1n)], [0]); // not used by the next act
    refused([approve(T0, 5n)], [0]); // used by none
    refused([approve(T0, 5n), increase(1n)], [0]); // an add needs both amounts
  });

  it("wants an add's approvals for the tokens of the position's pool, and refuses a position it cannot place", () => {
    // The amounts are the add's, the token is not the pool's: the approval cannot be used by the add.
    expect(intent([approve(T2, 5n), approve(T1, 6n), increase(1n)]).ok).toBe(false);
    expect(intent([approve(T1, 5n), approve(T0, 6n), increase(1n)])).toMatchObject({
      ok: false,
      refusal: { reason: 'approval' },
    });
    expect(intent([approve(T0, 5n), approve(T1, 6n), increase(1n)], roleOf, () => undefined)).toEqual({
      ok: false,
      refusal: { reason: 'unrecognised', path: [2] },
    });
  });

  it("refuses a call whose kind does not match its contract's role", () => {
    // The registry decodes a collect at the manager; the caller says that address is a token.
    expect(
      intent([collect(1n)], (chain, address) => (address === MANAGER.toLowerCase() ? 'token' : roleOf(chain, address))),
    ).toEqual({
      ok: false,
      refusal: { reason: 'unrecognised', path: [0] },
    });
    // An approve at a token the caller says is a manager.
    expect(
      intent([approve(T0, 5n)], (chain, address) => (address === T0 ? 'manager' : roleOf(chain, address))),
    ).toEqual({
      ok: false,
      refusal: { reason: 'unrecognised', path: [0] },
    });
  });

  it('keeps the collect bounds, so a bound below what is owed shows in the step', () => {
    const small = encodeFunctionData({
      abi,
      functionName: 'collect',
      args: [{ tokenId: 9n, recipient: WALLET, amount0Max: 1n, amount1Max: 2n }],
    });
    expect(intent([{ to: MANAGER, data: small, value: 0n }])).toEqual({
      ok: true,
      steps: [{ manager, kind: 'collect', tokenId: 9n, amount0Max: 1n, amount1Max: 2n }],
    });
  });

  it('needs no approval for a side that adds nothing', () => {
    const one = encodeFunctionData({
      abi,
      functionName: 'increaseLiquidity',
      args: [{ tokenId: 4n, amount0Desired: 0n, amount1Desired: 6n, amount0Min: 0n, amount1Min: 3n, deadline: 1n }],
    });
    expect(intent([approve(T1, 6n), { to: MANAGER, data: one, value: 0n }])).toMatchObject({ ok: true });
  });

  it('refuses native value on a call and a leaf of a contract that is not a manager', () => {
    expect(intent([{ ...collect(1n), value: 1n }])).toEqual({
      ok: false,
      refusal: { reason: 'native-value', path: [0] },
    });
    const decoded = decodeCalls(registry, CHAIN, [collect(1n)]);
    if (!decoded.ok) throw new Error('not decoded');
    expect(positionIntent(decoded.leaves, WALLET, () => undefined, poolTokens)).toEqual({
      ok: false,
      refusal: { reason: 'unrecognised', path: [0] },
    });
  });

  it('reads any run of acts as the acts, in order (against a naive oracle)', () => {
    const act = fc.oneof(
      fc.record({ kind: fc.constant('add' as const), id: fc.bigInt(1n, 99n) }),
      fc.record({ kind: fc.constant('collect' as const), id: fc.bigInt(1n, 99n) }),
      fc.record({ kind: fc.constant('decrease' as const), id: fc.bigInt(1n, 99n) }),
      fc.record({ kind: fc.constant('close' as const), id: fc.bigInt(1n, 99n) }),
    );
    fc.assert(
      fc.property(fc.array(act, { maxLength: 12 }), (acts) => {
        // An approval goes to its token, so it stays outside the manager's multicall; every other act alternates.
        const calls = acts.flatMap(({ kind, id }, index): Call[] => {
          const inner =
            kind === 'add'
              ? [increase(id)]
              : kind === 'collect'
                ? [collect(id)]
                : kind === 'decrease'
                  ? [decrease(id), collect(id)]
                  : [decrease(id), collect(id), burn(id)];
          const approvals = kind === 'add' ? [approve(T0, 5n), approve(T1, 6n)] : [];
          return [...approvals, ...(index % 2 === 0 ? [multicall(inner)] : inner)];
        });
        const expected = acts.map(({ kind, id }): PositionStep => {
          if (kind === 'add')
            return {
              manager,
              kind,
              tokenId: id,
              amount0Desired: 5n,
              amount1Desired: 6n,
              amount0Min: 4n,
              amount1Min: 3n,
              deadline: 1n,
            };
          if (kind === 'collect') return { manager, kind, tokenId: id, ...MAXED };
          return {
            manager,
            kind,
            tokenId: id,
            liquidity: 100n,
            amount0Min: 1n,
            amount1Min: 2n,
            deadline: 1n,
            ...MAXED,
          };
        });
        expect(intent(calls)).toEqual({ ok: true, steps: expected });
      }),
    );
  });
});
