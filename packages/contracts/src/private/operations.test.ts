import { describe, expect, it } from 'vitest';
import { inboxReadSchema } from './alerts.ts';
import {
  isFinal,
  OPERATION_KINDS,
  operationRequestSchema,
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

describe('signing', () => {
  const base = { index: 0, step: 'swap', chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', from: 'x', signBy: 10 };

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

  it('takes signed bytes or a sent hash, never both', () => {
    expect(submitTransactionSchema.safeParse({ bytes: '0x02f8' }).success).toBe(true);
    expect(submitTransactionSchema.safeParse({ txHash: '0xabc' }).success).toBe(true);
    expect(submitTransactionSchema.safeParse({ bytes: '0x02f8', txHash: '0xabc' }).success).toBe(false);
  });
});

describe('inbox', () => {
  it('marks some notifications or all', () => {
    expect(inboxReadSchema.safeParse({ all: true }).success).toBe(true);
    expect(inboxReadSchema.safeParse({ ids: [] }).success).toBe(false);
  });
});
