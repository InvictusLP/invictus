import { describe, expect, it } from 'vitest';
import { inboxReadSchema } from './alerts.ts';
import {
  isFinal,
  OPERATION_KINDS,
  operationListQuerySchema,
  operationPageSchema,
  operationRequestSchema,
  operationReviewSchema,
  operationSchema,
  signingPlanSchema,
  submitTransactionSchema,
  toSignSchema,
} from './operations.ts';

const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'base',
  poolKey: { kind: 'address', value: `0x${'1'.repeat(40)}` },
};
const swap = {
  kind: 'swap',
  pool,
  wallet: 'evm:0xabc',
  sell: 'quote',
  amount: '1500000',
  slippage: 'auto',
  speed: 'standard',
};

describe('operation request', () => {
  it('takes per-kind inputs with token amounts in base units', () => {
    expect(operationRequestSchema.safeParse(swap).success).toBe(true);
    expect(operationRequestSchema.safeParse({ ...swap, amount: '1.5' }).success).toBe(false);
    expect(operationRequestSchema.safeParse({ ...swap, kind: 'export-key' }).success).toBe(false);
  });

  it('names at most the two tokens of a swap it acknowledges as unverified', () => {
    const token = `0x${'7'.repeat(40)}`;
    expect(operationRequestSchema.safeParse({ ...swap, acknowledgedUnverified: [token] }).success).toBe(true);
    expect(operationRequestSchema.safeParse({ ...swap, acknowledgedUnverified: [token, token, token] }).success).toBe(
      false,
    );
  });

  it('no longer takes the prototype body with a client summary', () => {
    const prototype = { kind: 'claim-fees', subjects: ['pos-001'], chain: 'eip155:1', summary: 'Claim fees' };
    expect(operationRequestSchema.safeParse(prototype).success).toBe(false);
    expect(OPERATION_KINDS).not.toContain('claim-rewards');
  });

  it('ends a review that was never signed', () => {
    expect(isFinal('abandoned')).toBe(true);
    expect(isFinal('review')).toBe(false);
    expect(isFinal('confirmed')).toBe(false);
  });
});

describe('operation lists', () => {
  it('accepts a 200-character ID with every supported subject prefix', () => {
    for (const type of ['pool', 'position', 'wallet', 'token', 'operation', 'account']) {
      const subject = `${type}:${'x'.repeat(200)}`;
      expect(operationListQuerySchema.parse({ subject }).subject).toBe(subject);
    }
    expect(operationListQuerySchema.safeParse({ subject: `operation:${'x'.repeat(201)}` }).success).toBe(false);
  });

  it('preserves the existing subject formats and optional filter', () => {
    expect(operationListQuerySchema.safeParse({}).success).toBe(true);
    expect(operationListQuerySchema.safeParse({ subject: 'wallet:evm:0xabc' }).success).toBe(true);
    for (const subject of ['', 'operation:', 'operation', 'trader:id', 'other:id'])
      expect(operationListQuerySchema.safeParse({ subject }).success).toBe(false);
  });

  it('returns a page without a page-level percent', () => {
    const page = { items: [], nextCursor: null, asOf: 1 };
    expect(operationPageSchema.parse(page)).toEqual(page);
    expect(operationPageSchema.parse({ ...page, percent: { status: 'exact', value: '0', observedAt: 1 } })).toEqual(
      page,
    );
  });
});

describe('signing', () => {
  const base = { index: 0, step: 'swap', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', from: 'x', signBy: 10 };

  const evmTx = {
    chainId: 8453,
    nonce: 0,
    to: `0x${'2'.repeat(40)}`,
    data: '0x',
    value: '0',
    gas: '21000',
  };
  const item = (transaction: object) => ({
    ...base,
    chain: 'eip155:8453',
    sendAfter: null,
    format: 'evm-tx',
    evmTx: transaction,
    unsignedHash: '1'.repeat(64),
  });
  const operation = {
    id: 'op_12345678',
    kind: 'swap',
    subjects: [],
    chain: 'eip155:8453',
    wallet: 'evm:0xabc',
    status: 'review',
    review: null,
    awaiting: null,
    txHash: null,
    confirmations: null,
    includedAt: null,
    summary: 'Swap',
    detail: null,
    steps: [],
    order: null,
    error: null,
    source: 'chain',
    createdAt: 1,
    submittedAt: null,
    updatedAt: 1,
  };

  it('takes a rebalance range around the pool price, its lower edge above -100% and below the upper', () => {
    const rebalance = (lowPercent: unknown, highPercent: unknown) =>
      operationRequestSchema.safeParse({
        kind: 'rebalance',
        positionId: 'p-1',
        range: { lowPercent, highPercent },
        strategy: 'spot',
        slippage: 'auto',
        speed: 'standard',
      });
    for (const [low, high] of [
      ['-5', '5'],
      ['-99.999999999999999999', '0'],
      ['5', '5.000000000000000001'],
      ['-99.999999999999999999', '-99.999999999999999998'],
      ['0', '5'],
      ['9007199254740992', '9007199254740993'],
    ])
      expect(rebalance(low, high).success).toBe(true);
    for (const [low, high] of [
      ['-100', '5'],
      ['-101', '5'],
      ['5', '5'],
      ['5', '-5'],
    ])
      expect(rebalance(low, high).success).toBe(false);

    for (const invalid of [
      '',
      'bad',
      'abc',
      '1e2',
      '1.',
      'NaN',
      'Infinity',
      '1\n',
      '5\n',
      '1'.repeat(81),
      '1'.repeat(1025),
      5,
      null,
    ]) {
      for (const [low, high, field] of [
        [invalid, '5', 'lowPercent'],
        ['-5', invalid, 'highPercent'],
        [invalid, invalid, 'lowPercent'],
      ] as const) {
        const result = rebalance(low, high);
        expect(result.success).toBe(false);
        expect(result.error?.issues).toContainEqual(expect.objectContaining({ path: ['range', field] }));
      }
    }
  });

  it('pays claimed fees in the asset asked for, and starts a pool at a price in its quote token', () => {
    const claim = { kind: 'claim-fees', target: { scope: 'all' }, speed: 'standard' };
    expect(operationRequestSchema.safeParse(claim).success).toBe(false);
    expect(operationRequestSchema.safeParse({ ...claim, exitAsset: 'stable' }).success).toBe(true);
    const create = {
      kind: 'create-pool',
      pool: { chain: 'eip155:8453', protocol: 'uniswap', variant: 'v3' },
      wallet: 'evm:0xabc',
      base: 'native',
      quote: `0x${'2'.repeat(40)}`,
      fee: { feePercent: '0.3', spacing: 60 },
      startPrice: '0.5',
      hook: null,
      amountBase: '0',
      amountQuote: '0',
    };
    expect(operationRequestSchema.safeParse(create).success).toBe(true);
    expect(operationRequestSchema.safeParse({ ...create, startPrice: undefined, startPriceUsd: '1' }).success).toBe(
      false,
    );
  });

  it('names every position a batch acts on, up to the 100 one request may take', () => {
    const subjects = (count: number) => Array.from({ length: count }, (_, at) => ({ type: 'position', id: `p-${at}` }));
    expect(operationSchema.safeParse({ ...operation, subjects: subjects(100) }).success).toBe(true);
    expect(operationSchema.safeParse({ ...operation, subjects: subjects(101) }).success).toBe(false);
  });

  const order = { state: 'resting', filledPercent: '0', side: 'buy', atUsd: '0.95', inputBasis: 'market-cap' };

  it('carries an order on limit orders only, for every operation kind', () => {
    for (const kind of OPERATION_KINDS) {
      expect(operationSchema.safeParse({ ...operation, kind, order }).success).toBe(kind === 'limit-order');
      expect(operationSchema.safeParse({ ...operation, kind, order: null }).success).toBe(kind !== 'limit-order');
      const { order: _, ...withoutOrder } = operation;
      expect(operationSchema.safeParse({ ...withoutOrder, kind }).success).toBe(false);
    }
  });

  it('represents a limit order before placement, including review and placement failure', () => {
    for (const status of ['review', 'failed', 'expired', 'abandoned']) {
      const unplaced = {
        ...operation,
        kind: 'limit-order',
        status,
        order: { ...order, state: 'unplaced' },
        error: status === 'failed' ? { code: 'simulation_failed', message: 'Placement failed' } : null,
      };
      expect(operationSchema.parse(unplaced)).toEqual(unplaced);
      expect(operationPageSchema.parse({ items: [unplaced], nextCursor: null, asOf: 1 }).items).toEqual([unplaced]);
      expect(
        signingPlanSchema.parse({
          operation: unplaced,
          toSign: [item({ ...evmTx, type: 0, gasPrice: '0' })],
          signBy: 10,
        }).operation,
      ).toEqual(unplaced);
    }
  });

  it('keeps order fields required before and after placement', () => {
    for (const state of ['unplaced', 'resting', 'filled', 'cancelled', 'expired']) {
      const placed = {
        ...operation,
        kind: 'limit-order',
        status: state === 'unplaced' ? 'review' : 'finalized',
        order: { ...order, state },
      };
      expect(operationSchema.safeParse(placed).success).toBe(true);
      for (const field of Object.keys(order)) {
        const partialOrder: Record<string, unknown> = { ...order, state };
        delete partialOrder[field];
        expect(operationSchema.safeParse({ ...placed, order: partialOrder }).success).toBe(false);
      }
    }
    expect(
      operationSchema.safeParse({ ...operation, kind: 'limit-order', order: { ...order, state: 'unknown' } }).success,
    ).toBe(false);
  });

  it('requires the fee fields for the transaction type, including within a signing plan', () => {
    const cases = [
      { type: 0, fees: { gasPrice: '0' }, missing: [{}] },
      {
        type: 2,
        fees: { maxFeePerGas: '10', maxPriorityFeePerGas: '0' },
        missing: [{}, { maxFeePerGas: '10' }, { maxPriorityFeePerGas: '0' }, { gasPrice: '10' }],
      },
    ];
    for (const { type, fees, missing } of cases) {
      const valid = item({ ...evmTx, type, ...fees });
      expect(toSignSchema.safeParse(valid).success).toBe(true);
      expect(signingPlanSchema.safeParse({ operation, toSign: [valid], signBy: 10 }).success).toBe(true);
      for (const partialFees of missing) {
        const invalid = item({ ...evmTx, type, ...partialFees });
        expect(toSignSchema.safeParse(invalid).success).toBe(false);
        expect(signingPlanSchema.safeParse({ operation, toSign: [invalid], signBy: 10 }).success).toBe(false);
      }
    }
  });

  it('gives a Solana step its serialized transaction and a sign-by time', () => {
    const item = {
      ...base,
      sendAfter: null,
      format: 'solana-tx',
      solanaTx: { transaction: 'AQID', lastValidBlockHeight: 100 },
      unsignedHash: null,
    };
    expect(toSignSchema.safeParse(item).success).toBe(true);
    const { signBy: _, ...unbounded } = item;
    expect(toSignSchema.safeParse(unbounded).success).toBe(false);
  });

  it('orders steps one after another', () => {
    const evm = {
      ...base,
      index: 1,
      chain: 'eip155:8453',
      sendAfter: 0,
      format: 'evm-request',
      evmRequest: { chainId: 8453, to: `0x${'2'.repeat(40)}`, data: '0x', value: '0' },
    };
    expect(toSignSchema.parse(evm).sendAfter).toBe(0);
    expect(toSignSchema.safeParse({ ...evm, evmRequest: { ...evm.evmRequest, value: '0.1' } }).success).toBe(false);
  });

  it('keeps typed-data amounts in base-unit text through nested details and batches', () => {
    const typedData = {
      domain: { name: 'Permit2', chainId: 8453, verifyingContract: evmTx.to },
      types: { PermitDetails: [{ name: 'amount', type: 'uint160' }] },
      primaryType: 'PermitSingle',
      message: { details: { token: evmTx.to, amount: '1500000', expiration: 10, nonce: 0 } },
    };
    const typedItem = (data: object) => ({
      ...item({}),
      format: 'evm-typed-data',
      typedData: data,
    });
    for (const details of [typedData.message.details, [typedData.message.details]]) {
      const valid = typedItem({ ...typedData, message: { details } });
      expect(toSignSchema.parse(valid)).toMatchObject({ typedData: valid.typedData });
      expect(signingPlanSchema.safeParse({ operation, toSign: [valid], signBy: 10 }).success).toBe(true);
    }
    for (const amount of [0, 1.5, '1.5', '1e6', '-1', '', null, {}, [], (2n ** 256n).toString()]) {
      const details = { ...typedData.message.details, amount };
      for (const nested of [details, [typedData.message.details, details]]) {
        const invalid = typedItem({ ...typedData, message: { details: nested } });
        expect(toSignSchema.safeParse(invalid).success).toBe(false);
        expect(signingPlanSchema.safeParse({ operation, toSign: [invalid], signBy: 10 }).success).toBe(false);
      }
    }
    expect(toSignSchema.safeParse(typedItem({ ...typedData, domain: { chainId: 8453.5 } })).success).toBe(false);
  });

  it('takes signed bytes or a sent hash, never both', () => {
    expect(submitTransactionSchema.safeParse({ bytes: '0x02f8' }).success).toBe(true);
    expect(submitTransactionSchema.safeParse({ txHash: '0xabc' }).success).toBe(true);
    expect(submitTransactionSchema.safeParse({ bytes: '0x02f8', txHash: '0xabc' }).success).toBe(false);
  });
});

describe('decoded calls', () => {
  const token = { chain: 'eip155:1', address: null, symbol: 'ETH', name: 'Ether', logo: null, decimals: 18 };
  const transactions = (token: object | null, units: string | null) => [
    { index: 0, step: 'swap', chain: 'eip155:1', decoded: [{ label: 'Call', token, units, to: null }] },
  ];

  it('keeps any amount beside its token decimals, including zero', () => {
    const schema = operationReviewSchema.shape.transactions;
    expect(schema.parse(transactions(token, '1500000000000000000'))[0]?.decoded[0]?.token?.decimals).toBe(18);
    for (const amount of ['0', '1']) {
      const result = schema.safeParse(transactions(null, amount));
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual([0, 'decoded', 0, 'token']);
    }
    const { decimals: _, ...withoutDecimals } = token;
    expect(schema.safeParse(transactions(withoutDecimals, '1')).success).toBe(false);
    expect(schema.safeParse(transactions(token, '1.5')).success).toBe(false);
  });

  it('allows calls without an amount, with or without a token', () => {
    for (const ref of [null, token])
      expect(operationReviewSchema.shape.transactions.safeParse(transactions(ref, null)).success).toBe(true);
  });

  it('preserves reviewed signing payloads and rejects malformed bindings', () => {
    const schema = operationReviewSchema.shape.transactions;
    const step = transactions(null, null)[0];
    for (const signingPayload of [
      { format: 'evm-call', to: `0x${'2'.repeat(40)}`, data: '0x1234', value: '1' },
      { format: 'evm-call', to: `0x${'2'.repeat(40)}`, data: '0x1234', value: '1', maxNetworkFee: '6300000000000000' },
      { format: 'solana-message', message: 'AQID' },
    ])
      expect(schema.parse([{ ...step, signingPayload }])[0]?.signingPayload).toEqual(signingPayload);
    for (const signingPayload of [
      { format: 'evm-call', to: `0x${'2'.repeat(40)}`, data: '0x1234', value: '1.5' },
      { format: 'evm-call', to: `0x${'2'.repeat(40)}`, data: '0x1234' },
      { format: 'evm-call', to: `0x${'2'.repeat(40)}`, data: '0x1234', value: '1', maxNetworkFee: '0.5' },
      { format: 'solana-message', message: 'not base64' },
      { format: 'solana-message', message: '' },
    ])
      expect(schema.safeParse([{ ...step, signingPayload }]).success).toBe(false);
  });
});

describe('inbox', () => {
  it('marks some notifications or all', () => {
    expect(inboxReadSchema.safeParse({ all: true }).success).toBe(true);
    expect(inboxReadSchema.safeParse({ ids: [] }).success).toBe(false);
  });
});
