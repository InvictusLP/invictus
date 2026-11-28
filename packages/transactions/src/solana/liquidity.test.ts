import { describe, expect, it } from 'vitest';
import type { SolanaLeaf } from './decode.ts';
import { type LiquidityIntent, liquidityIntent, verifyLiquiditySimulation } from './liquidity.ts';
import { computeBudgetProgram, meteoraDammProgram, meteoraDlmmProgram, raydiumClmmProgram } from './programs.ts';
import type { SolanaSimulation, SolanaSimulationPort } from './verify.ts';

const leaf = (program: string, name: string, args: Record<string, unknown>, index = 0): SolanaLeaf =>
  ({ index, program, name, args }) as SolanaLeaf;
const dammAdd = (owner = 'w', over: Record<string, unknown> = {}) =>
  leaf(meteoraDammProgram.address, 'addLiquidity', {
    pool: 'pool',
    position: 'pos',
    owner,
    tokenAAccount: 'a',
    tokenBAccount: 'b',
    tokenAMint: 'A',
    tokenBMint: 'B',
    liquidityDelta: 1n,
    tokenAAmountThreshold: 100n,
    tokenBAmountThreshold: 200n,
    ...over,
  });
const budget = leaf(computeBudgetProgram.address, 'setComputeUnitLimit', {}, 1);

const dlmmAdd = leaf(meteoraDlmmProgram.address, 'addLiquidityByStrategy2', {
  pool: 'p',
  position: 'q',
  sender: 'w',
  userTokenX: 'x',
  userTokenY: 'y',
  mintX: 'X',
  mintY: 'Y',
  amountX: 1n,
  amountY: 2n,
});
const dlmmRemoveLeaf = leaf(meteoraDlmmProgram.address, 'removeLiquidityByRange2', {
  pool: 'p',
  position: 'q',
  sender: 'w',
  userTokenX: 'x',
  userTokenY: 'y',
  mintX: 'X',
  mintY: 'Y',
});
const open = (over: object = {}, index = 1) =>
  leaf(
    meteoraDlmmProgram.address,
    'initializePosition2',
    { payer: 'w', position: 'q', pool: 'p', owner: 'w', ...over },
    index,
  );
const close = (over: object = {}, index = 1, name = 'closePosition2') =>
  leaf(meteoraDlmmProgram.address, name, { position: 'q', sender: 'w', rentReceiver: 'w', ...over }, index);

describe('liquidityIntent', () => {
  it('allows the opening of the position an add fills and the closing of the one a removal empties, no other', () => {
    expect(liquidityIntent([open(), dlmmAdd], 'w')).toMatchObject({ ok: true, intent: { kind: 'add', position: 'q' } });
    expect(liquidityIntent([dlmmRemoveLeaf, close()], 'w')).toMatchObject({ ok: true, intent: { kind: 'remove' } });
    expect(liquidityIntent([dlmmRemoveLeaf, close({}, 1, 'closePositionIfEmpty')], 'w')).toMatchObject({ ok: true });
    for (const bad of [
      open({ position: 'z' }),
      open({ pool: 'z' }),
      open({ owner: 'x' }),
      open({ payer: 'x' }),
      close(),
    ])
      expect(liquidityIntent([bad, dlmmAdd], 'w')).toMatchObject({
        ok: false,
        reason: 'other-instruction',
        index: bad.index,
      });
    for (const bad of [close({ rentReceiver: 'x' }), close({ sender: 'x' }), close({ position: 'z' }), open()])
      expect(liquidityIntent([dlmmRemoveLeaf, bad], 'w')).toMatchObject({
        ok: false,
        reason: 'other-instruction',
        index: bad.index,
      });
  });

  it('reads an add of each program and a removal, with only a compute budget beside it', () => {
    expect(liquidityIntent([budget, dammAdd()], 'w')).toEqual({
      ok: true,
      intent: {
        kind: 'add',
        program: meteoraDammProgram.address,
        pool: 'pool',
        position: 'pos',
        wallet: 'w',
        sides: [
          { account: 'a', mint: 'A' },
          { account: 'b', mint: 'B' },
        ],
        bounds: [100n, 200n],
      },
    });
    const dlmmRemove = leaf(meteoraDlmmProgram.address, 'removeLiquidityByRange2', {
      pool: 'p',
      position: 'q',
      sender: 'w',
      userTokenX: 'x',
      userTokenY: 'y',
      mintX: 'X',
      mintY: 'Y',
    });
    expect(liquidityIntent([dlmmRemove], 'w')).toMatchObject({
      ok: true,
      intent: { kind: 'remove', bounds: [null, null] },
    });
    const clmmRemove = leaf(raydiumClmmProgram.address, 'decreaseLiquidityV2', {
      pool: 'p',
      personalPosition: 'q',
      owner: 'w',
      recipientAccount0: 'x',
      recipientAccount1: 'y',
      mint0: 'X',
      mint1: 'Y',
      amount0Min: 5n,
      amount1Min: 6n,
    });
    expect(liquidityIntent([clmmRemove], 'w')).toMatchObject({
      ok: true,
      intent: { kind: 'remove', bounds: [5n, 6n] },
    });
  });

  it('refuses another signer, a second act, another instruction, a swap and one account for both sides', () => {
    expect(liquidityIntent([dammAdd('x')], 'w')).toMatchObject({ ok: false, reason: 'other-signer' });
    expect(liquidityIntent([dammAdd(), { ...dammAdd(), index: 2 }], 'w')).toMatchObject({
      reason: 'several-liquidity',
      index: 2,
    });
    const swap = leaf(meteoraDammProgram.address, 'swap', {}, 3);
    expect(liquidityIntent([dammAdd(), swap], 'w')).toMatchObject({ reason: 'other-instruction', index: 3 });
    expect(liquidityIntent([budget], 'w')).toMatchObject({ reason: 'no-liquidity' });
    expect(liquidityIntent([dammAdd('w', { tokenBAccount: 'a' })], 'w')).toMatchObject({ reason: 'other-signer' });
  });
});

const state = (mint: string, amount: bigint, owner = 'w') => ({ mint, owner, amount });
const add: LiquidityIntent = {
  kind: 'add',
  program: 'p',
  pool: 'pool',
  position: 'pos',
  wallet: 'w',
  sides: [
    { account: 'a', mint: 'A' },
    { account: 'b', mint: 'B' },
  ],
  bounds: [100n, 200n],
};
const remove: LiquidityIntent = { ...add, kind: 'remove', bounds: [10n, null] };
const sim = (a: [bigint, bigint], b: [bigint, bigint], over: Partial<SolanaSimulation> = {}): SolanaSimulation => ({
  slot: 9n,
  failed: false,
  accounts: {
    a: { before: state('A', a[0]), after: state('A', a[1]) },
    b: { before: state('B', b[0]), after: state('B', b[1]) },
  },
  ...over,
});
const run = (liquidity: LiquidityIntent, answer: SolanaSimulation | Error, confirmed: [bigint, bigint]) =>
  verifyLiquiditySimulation(
    {
      simulate: async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    } satisfies SolanaSimulationPort,
    { wire: new Uint8Array(), liquidity, confirmed },
  );

describe('verifyLiquiditySimulation', () => {
  it('accepts an add that spends within both bounds and a removal that pays at least them', async () => {
    expect(await run(add, sim([1_000n, 950n], [1_000n, 850n]), [60n, 160n])).toEqual({
      ok: true,
      moved: [50n, 150n],
      slot: 9n,
    });
    expect(await run(remove, sim([0n, 12n], [0n, 0n]), [11n, 0n])).toMatchObject({ ok: true, moved: [12n, 0n] });
  });

  it('refuses an add past either bound and a removal below either', async () => {
    expect(await run(add, sim([1_000n, 850n], [1_000n, 850n]), [200n, 200n])).toEqual({
      ok: false,
      reason: 'outside-bounds',
    });
    expect(await run(add, sim([1_000n, 950n], [1_000n, 850n]), [40n, 200n])).toEqual({
      ok: false,
      reason: 'outside-bounds',
    });
    expect(await run(remove, sim([0n, 12n], [0n, 0n]), [13n, 0n])).toEqual({ ok: false, reason: 'outside-bounds' });
    expect(await run(remove, sim([0n, 9n], [0n, 0n]), [5n, 0n])).toEqual({ ok: false, reason: 'outside-bounds' });
    expect(await run(remove, sim([0n, 12n], [0n, 0n]), [0n, 0n])).toEqual({ ok: false, reason: 'outside-bounds' });
  });

  it('refuses a side that moves the wrong way, nothing moving, foreign or wrong-mint accounts, and a bad run', async () => {
    expect(await run(add, sim([1_000n, 1_050n], [1_000n, 850n]), [200n, 200n])).toEqual({
      ok: false,
      reason: 'wrong-direction',
    });
    expect(await run(add, sim([1_000n, 1_000n], [1_000n, 1_000n]), [200n, 200n])).toEqual({
      ok: false,
      reason: 'wrong-direction',
    });
    const base = sim([1_000n, 950n], [1_000n, 850n]);
    const foreign = {
      ...base,
      accounts: { ...base.accounts, a: { before: state('A', 1_000n, 'x'), after: state('A', 950n, 'x') } },
    };
    expect(await run(add, foreign, [200n, 200n])).toEqual({ ok: false, reason: 'not-the-wallets' });
    const mint = {
      ...base,
      accounts: { ...base.accounts, b: { before: state('C', 1_000n), after: state('C', 850n) } },
    };
    expect(await run(add, mint, [200n, 200n])).toEqual({ ok: false, reason: 'accounts-unknown' });
    expect(await run(add, sim([1_000n, 950n], [1_000n, 850n], { failed: true }), [200n, 200n])).toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(await run(add, new Error('rpc'), [200n, 200n])).toEqual({ ok: false, reason: 'unreadable' });
  });
});
