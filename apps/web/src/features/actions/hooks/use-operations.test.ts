import { operationSchema, signingPlanSchema } from '@invictus/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notices } from '@/components/ui/toast';
import { BUILD_EPOCH } from '../../../../mocks/config.ts';
import { createMockRuntime } from '../../../../mocks/runtime.ts';
import { operations } from '../model/operations.ts';
import { useConfirmOperation, useOperation } from './use-operations.ts';

const mocks = vi.hoisted(() => ({
  sign: vi.fn(),
  signChallenge: vi.fn(),
  post: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  query: vi.fn(),
  cache: vi.fn(),
}));
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ setQueryData: mocks.cache }),
  useQuery: mocks.query,
}));
vi.mock('@/providers/auth', () => ({
  useAccountId: () => 'account-test',
  useAuth: () => ({
    status: 'signed-in',
    account: { id: 'account-test' },
    sign: mocks.sign,
    signChallenge: mocks.signChallenge,
  }),
}));
vi.mock('@/api', async (original) => ({
  ...(await original<typeof import('@/api')>()),
  post: mocks.post,
  get: mocks.get,
  remove: mocks.remove,
}));
vi.mock('@/components/ui/toast', () => ({ notices: { actionPending: vi.fn(), actionFailed: vi.fn() } }));

const runtime = createMockRuntime({ scenario: 'healthy', epoch: BUILD_EPOCH, frozen: true });
const pool = runtime.market.find((pool) => pool.identity.chain !== 'solana');
if (!pool) throw new Error('no EVM pool');
const operation = operationSchema.parse(
  runtime.request(
    '/v1/operations',
    {
      method: 'POST',
      idempotencyKey: 'hook-test',
      body: {
        kind: 'swap',
        pool: pool.identity,
        wallet: `evm:0x${'4'.repeat(40)}`,
        sell: 'quote',
        amount: '1000000',
        slippage: 'auto',
        speed: 'standard',
      },
    },
    BUILD_EPOCH,
  ).body,
);
if (!operation.review) throw new Error('no review');
const plan = signingPlanSchema.parse(
  runtime.request(
    `/v1/operations/${operation.id}/confirm`,
    {
      method: 'POST',
      body: { reviewHash: operation.review.hash, acknowledged: [] },
    },
    BUILD_EPOCH,
  ).body,
);
const accepted = { ...operation, status: 'pending' };
const words = { progress: 'Swapping', done: 'Swapped' };

describe('submitting a wallet answer', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    operations.keepOnly(null);
    vi.spyOn(Date, 'now').mockReturnValue(BUILD_EPOCH * 1000);
    mocks.remove.mockResolvedValue(undefined);
    mocks.get.mockResolvedValue(accepted);
    mocks.post.mockResolvedValueOnce(plan);
  });

  it('pauses a pending operation in a hidden tab and checks it on return', () => {
    useOperation(operation.id);
    const options = mocks.query.mock.lastCall?.[0];
    expect(options.refetchIntervalInBackground).toBe(false);
    expect(options.refetchOnWindowFocus({ state: { data: accepted } })).toBe(true);
    expect(options.refetchOnWindowFocus({ state: { data: { status: 'failed' } } })).toBe(false);
  });

  it('keeps a broadcast hash after submission fails and retries it without signing again', async () => {
    const answer = { txHash: `0x${'a'.repeat(64)}` };
    mocks.sign.mockResolvedValue(answer);
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    expect(await useConfirmOperation()(operation, [], words)).toBe(operation.id);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(notices.actionFailed).not.toHaveBeenCalled();
    expect(operations.list()[0]?.submission).toEqual({ index: 0, ...answer });

    useOperation(operation.id);
    const options = mocks.query.mock.calls[0]?.[0] as {
      queryFn: (context: { signal: AbortSignal }) => Promise<unknown>;
    };
    const context = { signal: new AbortController().signal };
    mocks.post.mockRejectedValueOnce(new Error('still offline'));
    await expect(options.queryFn(context)).rejects.toThrow('still offline');
    expect(operations.list()[0]?.submission).toEqual({ index: 0, ...answer });
    mocks.post.mockResolvedValueOnce(accepted);
    await options.queryFn(context);
    expect(operations.list()[0]?.submission).toBeUndefined();
    expect(mocks.sign).toHaveBeenCalledOnce();
    const submissions = mocks.post.mock.calls.slice(1);
    expect(submissions).toHaveLength(3);
    for (const call of submissions) expect(call).toEqual(submissions[0]);
    expect(submissions[0]?.[3]).toEqual({ idempotencyKey: `step-${operation.id}-0` });
    await options.queryFn(context);
    expect(mocks.post).toHaveBeenCalledTimes(4);
  });

  it('closes an operation when signed bytes were not accepted', async () => {
    mocks.sign.mockResolvedValue({ bytes: 'signed' });
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    expect(await useConfirmOperation()(operation, [], words)).toBeNull();
    expect(operations.list()).toEqual([]);
    expect(mocks.remove).toHaveBeenCalledWith(`/v1/operations/${operation.id}`);
    expect(notices.actionFailed).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Nothing was sent'),
      expect.any(String),
    );
  });

  it('rejects changed transaction data before calling the wallet, even if confirm replaces its review', async () => {
    const first = plan.toSign[0];
    if (first?.format !== 'evm-tx') throw new Error('expected an EVM step');
    const tx = { ...first.evmTx, data: '0xdeadbeef' };
    mocks.post.mockReset().mockResolvedValueOnce({
      ...plan,
      operation: {
        ...operation,
        review: {
          ...operation.review,
          transactions: operation.review?.transactions.map((step) => ({
            ...step,
            signingPayload: { format: 'evm-call', to: tx.to, data: tx.data, value: tx.value },
          })),
        },
      },
      toSign: [{ ...first, evmTx: tx }, ...plan.toSign.slice(1)],
    });
    expect(await useConfirmOperation()(operation, [], words)).toBeNull();
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledWith(`/v1/operations/${operation.id}`);
  });

  it('checks again before signing the next step after waiting for the wallet', async () => {
    const first = plan.toSign[0];
    const review = operation.review;
    const shown = review?.transactions[0];
    if (!first || !shown || !review) throw new Error('expected a reviewed step');
    const twoSteps = { ...operation, review: { ...review, transactions: [shown, { ...shown, index: 1 }] } };
    mocks.post
      .mockReset()
      .mockResolvedValueOnce({ ...plan, toSign: [first, { ...first, index: 1, sendAfter: 0 }] })
      .mockResolvedValueOnce(accepted);
    mocks.sign.mockImplementation(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(first.signBy * 1000);
      return { bytes: 'signed' };
    });
    expect(await useConfirmOperation()(twoSteps, [], words)).toBe(operation.id);
    expect(mocks.sign).toHaveBeenCalledOnce();
    expect(mocks.post).toHaveBeenCalledTimes(2);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it.each([{ bytes: 'signed' }, { txHash: `0x${'a'.repeat(64)}` }])(
    'tracks an accepted wallet answer: %o',
    async (answer) => {
      mocks.sign.mockResolvedValue(answer);
      mocks.post.mockResolvedValueOnce(accepted);
      expect(await useConfirmOperation()(operation, [], words)).toBe(operation.id);
      expect(operations.list()[0]?.submission).toBeUndefined();
      expect(mocks.cache).toHaveBeenCalledWith(expect.any(Array), accepted);
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );
});

describe('a send that asks a step-up', () => {
  const stepped = { ...operation, review: { ...operation.review, stepUpRequired: true } } as typeof operation;
  const challenge = (text: string) => ({ challengeId: 'su-00000001', challenge: text, expiresAt: BUILD_EPOCH + 60 });
  const ours = `INVICTUS step-up\naction: send\noperation: ${operation.id}\nnonce: abc`;

  beforeEach(() => {
    vi.resetAllMocks();
    operations.keepOnly(null);
    vi.spyOn(Date, 'now').mockReturnValue(BUILD_EPOCH * 1000);
    mocks.remove.mockResolvedValue(undefined);
    mocks.signChallenge.mockResolvedValue('0xsigned');
    mocks.sign.mockResolvedValue({ bytes: '0xtx' });
  });

  it("signs INVICTUS's challenge with the sending wallet and confirms with the proof", async () => {
    mocks.post
      .mockResolvedValueOnce(challenge(ours))
      .mockResolvedValueOnce({ stepUpId: 'su-grant-1', validUntil: BUILD_EPOCH + 60 })
      .mockResolvedValueOnce(plan)
      .mockResolvedValue(accepted);
    expect(await useConfirmOperation()(stepped, [], words)).toBe(operation.id);
    expect(mocks.signChallenge).toHaveBeenCalledWith(`0x${'4'.repeat(40)}`, ours);
    const confirmCall = mocks.post.mock.calls.find(([path]) => String(path).endsWith('/confirm'));
    expect(confirmCall?.[1]).toMatchObject({ stepUpId: 'su-grant-1' });
  });

  it("signs nothing when the challenge is not INVICTUS's own for this send", async () => {
    const confirm = useConfirmOperation();
    for (const text of [
      'Sign in to evil.example',
      ours.replace(operation.id, 'op-other-1'),
      ours.replace('action: send', 'action: export-key'),
      `${ours}\nuri: https://evil.example`,
    ]) {
      mocks.post.mockReset();
      mocks.post.mockResolvedValueOnce(challenge(text));
      expect(await confirm(stepped, [], words)).toBeNull();
    }
    expect(mocks.signChallenge).not.toHaveBeenCalled();
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(notices.actionFailed).toHaveBeenCalled();
  });
});
