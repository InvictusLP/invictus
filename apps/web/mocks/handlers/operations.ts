// `POST /v1/operations` and `GET /v1/operations/{id}` (WP-39 draft): what the backend will say of an operation the user
// confirmed. A sample: nothing is sent, every operation says `source: 'preview'`, and its status is a pure function of
// the time since it was accepted and the scenario, so a test reads the same answer twice. The client shows only what
// this says; it never finishes an operation by itself.
import {
  type Operation,
  type OperationRequest,
  type OperationStep,
  operationListQuerySchema,
  operationListSchema,
  operationRequestSchema,
  operationSchema,
} from '@/internal/schemas/private';
import { fixed, quoteUsd, usdPriceAt } from '../data/pool-market.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { findPool } from './pool.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';

/** The most operations the mock keeps; the oldest goes first. A real backend keeps them in its database. */
const KEPT = 500;
/** When an accepted operation is broadcast, and when it is included, in seconds after it was accepted. */
const BROADCAST_S = 0.8;
const INCLUDED_S = 2;
/** How fast confirmations come in the mock: one every quarter second, so a chain's finality is seconds, not minutes. */
const PER_CONFIRMATION_S = 0.25;
/**
 * The confirmations each chain needs before an operation is final. `INFERRED`: Solana's finalized commitment is 32
 * slots; Ethereum's finality is two epochs (64 blocks); the rollups and other chains are taken as final at inclusion
 * by their sequencer here, which their real finality is not.
 */
const REQUIRED: Record<string, number> = { 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 32, 'eip155:1': 64 };

/** How long each step of an operation of several transactions takes in the mock, in seconds. */
const STEP_S = 0.9;
/**
 * The steps of an operation the mock sends as several transactions: a zap or a deposit on an EVM chain (owner,
 * 2026-10-22: no atomic zap contract yet). A zap approves the coin, swaps it and mints, its fee taken from the swap;
 * a deposit of the two tokens approves, mints and pays its fee step. Solana sends either as one transaction.
 */
const STEPS: Partial<Record<OperationRequest['kind'], readonly OperationStep[]>> = {
  zap: ['approve', 'swap', 'mint'],
  'create-position': ['approve', 'mint', 'fee'],
  add: ['approve', 'mint'],
  remove: ['withdraw', 'collect'],
  close: ['withdraw', 'collect'],
  'claim-fees': ['collect'],
  rebalance: ['withdraw', 'swap', 'mint'],
  'limit-order': ['approve', 'order'],
};
const stepsOf = (request: Pick<OperationRequest, 'kind' | 'chain'>): readonly OperationStep[] =>
  request.chain?.startsWith('eip155:') ? (STEPS[request.kind] ?? []) : [];
/** In words, for a failure that names its step. */
const STEP_WORD: Record<OperationStep, string> = {
  approve: 'approval',
  wrap: 'wrap',
  swap: 'swap',
  mint: 'deposit',
  withdraw: 'withdrawal',
  collect: 'collection',
  order: 'order',
  fee: 'fee step',
};

type Entry = { request: OperationRequest; id: string; at: number; key: string };
const accepted = new Map<string, Entry>();
const byKey = new Map<string, string>();

const hash = (text: string, alphabet: string, length: number) => {
  let seed = [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 2_147_483_647, 7);
  return Array.from({ length }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return alphabet[seed % alphabet.length];
  }).join('');
};

/**
 * An operation of several transactions as it stands: each step pending for `STEP_S` and then done, one after another;
 * in the failing scenario its second step fails and those after it never start, and in the dropping one the step
 * pending at the deadline is dropped.
 */
const stepped = (entry: Entry, steps: readonly OperationStep[], now: number, scenario: Scenario): Operation => {
  const elapsed = now - entry.at;
  const at = Math.min(steps.length, Math.floor(elapsed / STEP_S));
  const stuck = scenario === 'operations-stuck' ? Math.min(1, steps.length - 1) : null;
  const failing =
    scenario === 'operations-fail' ? Math.min(1, steps.length - 1) : scenario === 'operations-drop' ? 0 : null;
  const reached = Math.min(at, stuck ?? steps.length, failing ?? steps.length);
  const hashOf = (index: number) => `0x${hash(`${entry.id}-${index}`, '0123456789abcdef', 64)}`;
  const ended = failing !== null && at > failing;
  const rows = steps.map((step, index) => ({
    step,
    status:
      index < reached
        ? ('done' as const)
        : index === reached && ended
          ? ('failed' as const)
          : index === reached && reached < steps.length
            ? ('pending' as const)
            : ('waiting' as const),
    txHash: index < reached || (index === reached && ended && scenario === 'operations-fail') ? hashOf(index) : null,
  }));
  const failed = rows.find((row) => row.status === 'failed');
  const last = rows.findLast((row) => row.txHash !== null);
  const base = {
    id: entry.id,
    kind: entry.request.kind,
    subjects: entry.request.subjects,
    chain: entry.request.chain,
    summary: entry.request.summary,
    detail: entry.request.detail,
    steps: rows,
    txHash: last?.txHash ?? null,
    required: 1,
    source: 'preview' as const,
    submittedAt: Math.floor(entry.at),
    updatedAt: Math.floor(now),
  };
  if (failed && scenario === 'operations-drop')
    return {
      ...base,
      status: 'dropped',
      confirmations: 0,
      includedAt: null,
      error: { code: 'deadline', message: `The ${STEP_WORD[failed.step]} was not included before its deadline` },
    };
  if (failed)
    return {
      ...base,
      status: 'failed',
      confirmations: 0,
      includedAt: null,
      error: {
        code: 'reverted',
        message: `The ${STEP_WORD[failed.step]} reverted: the price moved past your slippage. The steps before it stand`,
      },
    };
  if (reached < steps.length)
    return {
      ...base,
      status: reached === 0 ? 'submitted' : 'pending',
      confirmations: 0,
      includedAt: null,
      error: null,
    };
  return {
    ...base,
    // A limit order placed rests on the book, open: the mock never fills it.
    status: entry.request.kind === 'limit-order' ? 'confirmed' : 'finalized',
    confirmations: 1,
    includedAt: String(300_000_000 + Math.floor(entry.at)),
    error: null,
  };
};

/** The operation as it stands `now` seconds (fractional) after the epoch, in the scenario chosen. */
const statusOf = (entry: Entry, now: number, scenario: Scenario): Operation => {
  const { request } = entry;
  const steps = stepsOf(request);
  if (steps.length > 0) return stepped(entry, steps, now, scenario);
  const elapsed = now - entry.at;
  // Quick zap is a short preview, not a simulation of real chain finality.
  const quick = request.kind === 'zap';
  const broadcastAfter = quick ? 0.15 : BROADCAST_S;
  const includedAfter = quick ? 0.4 : INCLUDED_S;
  const required = request.chain ? (REQUIRED[request.chain] ?? 1) : 1;
  const solana = request.chain?.startsWith('solana:') ?? false;
  const txHash =
    request.chain === null || elapsed < broadcastAfter
      ? null
      : solana
        ? hash(entry.id, '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 88)
        : `0x${hash(entry.id, '0123456789abcdef', 64)}`;
  const base = {
    id: entry.id,
    kind: request.kind,
    subjects: request.subjects,
    chain: request.chain,
    summary: request.summary,
    detail: request.detail,
    steps: [],
    txHash,
    required,
    source: 'preview' as const,
    submittedAt: Math.floor(entry.at),
    updatedAt: Math.floor(now),
  };
  if (elapsed < broadcastAfter)
    return { ...base, status: 'submitted', confirmations: 0, includedAt: null, error: null };
  // Left unclear: broadcast and never seen included, as when an RPC loses it; the client keeps watching.
  if (scenario === 'operations-stuck' || elapsed < includedAfter)
    return { ...base, status: 'pending', confirmations: 0, includedAt: null, error: null };
  if (scenario === 'operations-fail')
    return {
      ...base,
      status: 'failed',
      confirmations: 0,
      includedAt: null,
      error: { code: 'reverted', message: 'The price moved past your slippage before it was included' },
    };
  if (scenario === 'operations-drop')
    return {
      ...base,
      txHash: null,
      status: 'dropped',
      confirmations: 0,
      includedAt: null,
      error: { code: 'deadline', message: 'Not included before its deadline; nothing was spent' },
    };
  const confirmationStep = quick ? 0.5 / Math.max(1, required - 1) : PER_CONFIRMATION_S;
  const confirmations = Math.min(required, 1 + Math.floor((elapsed - includedAfter) / confirmationStep));
  return {
    ...base,
    status:
      request.kind !== 'limit-order' && (request.chain === null || confirmations >= required)
        ? 'finalized'
        : 'confirmed',
    confirmations,
    includedAt: request.chain === null ? null : String(300_000_000 + Math.floor(entry.at)),
    error: null,
  };
};

/**
 * An open limit order taken off the book (owner, 2026-10-23): once a `cancel-order` naming it is included, the order
 * reads `dropped` with the code `cancelled`. Any other operation is as it stands.
 */
const withCancel = (operation: Operation, now: number, scenario: Scenario): Operation => {
  if (operation.kind !== 'limit-order' || operation.status !== 'confirmed') return operation;
  const cancel = [...accepted.values()].find(
    (entry) => entry.request.kind === 'cancel-order' && entry.request.subjects[0] === operation.id,
  );
  const cancelled = cancel ? statusOf(cancel, now, scenario).status : null;
  if (cancelled !== 'confirmed' && cancelled !== 'finalized') return operation;
  return {
    ...operation,
    status: 'dropped',
    updatedAt: Math.floor(now),
    error: { code: 'cancelled', message: 'Cancelled: nothing filled, and the tokens are back in your wallet' },
  };
};

/**
 * Accepts an operation. The same `Idempotency-Key` answers the operation it made the first time, so a request sent
 * twice changes nothing twice. A key is required, as on every route that changes something.
 */
export const submitOperation = (
  body: unknown,
  key: string | undefined,
  scenario: Scenario,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The API failed.');
  if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 5);
  if (!key || !/^[\w-]{8,64}$/.test(key)) return error(400, 'bad_request', 'An Idempotency-Key header is required.');
  const known = byKey.get(key);
  const repeat = known ? accepted.get(known) : undefined;
  if (repeat) return { status: 200, body: operationSchema.parse(statusOf(repeat, now, scenario)) };
  const parsed = operationRequestSchema.safeParse(body);
  if (!parsed.success) return error(400, 'bad_request', 'An operation is a kind, its subjects, a chain and a summary.');
  const id = `op-${hash(key, '0123456789abcdefghijklmnopqrstuvwxyz', 20)}`;
  const entry = { request: parsed.data, id, at: now, key };
  accepted.set(id, entry);
  byKey.set(key, id);
  if (accepted.size > KEPT) {
    const oldest = accepted.values().next().value;
    if (oldest) {
      accepted.delete(oldest.id);
      byKey.delete(oldest.key);
    }
  }
  return { status: 202, body: operationSchema.parse(statusOf(entry, now, scenario)) };
};

export const readOperation = (id: string, scenario: Scenario, now: number): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The API failed.');
  const entry = accepted.get(id);
  if (!entry) return error(404, 'not_found', 'No operation of this account has that id.');
  return { status: 200, body: operationSchema.parse(withCancel(statusOf(entry, now, scenario), now, scenario)) };
};

/** The key of a pool, as the client names it: the five parts of its link. */
const keyOf = (pool: PoolDefinition) =>
  [
    pool.identity.chain,
    pool.identity.protocol,
    pool.identity.variant,
    pool.identity.deployment,
    pool.identity.poolKey.value,
  ].join('/');

type Detail = Operation['detail'];

/** Dollar amounts the past actions of a pool were made of, picked by the pool's key. */
const PAST_USD = [50, 120, 250, 500, 1000, 2500];

/**
 * What a pool's history starts with, before anything sent in this tab (owner, 2026-10-22: zaps, position actions and
 * limit orders together): past operations, about a day apart, the newest a limit order still open. On an EVM chain
 * the first zap failed at its swap, so the history shows how a failure reads.
 */
const pastOfPool = (pool: PoolDefinition, positionId: string | null, now: number): Operation[] => {
  const subject = keyOf(pool);
  const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
  const evm = pool.identity.chain.startsWith('eip155:');
  const seed = hash(subject, '0123456789', 8);
  const dollars = (index: number) => PAST_USD[(Number(seed[index]) + index) % PAST_USD.length] ?? 100;
  const usd = (index: number) => dollars(index).toLocaleString('en-US');
  const priceUsd = Number(usdPriceAt(pool, now));
  const quotePrice = Number(quoteUsd(pool));
  const amount = (value: number, price: number) => fixed(value / price, value / price < 1 ? 8 : 4);
  // What a row moves: both tokens, half of the worth each, or one token for all of it.
  const both = (value: number): Detail => ({
    amounts: [
      { symbol: pool.base.symbol, amount: amount(value / 2, priceUsd) },
      { symbol: pool.quote.symbol, amount: amount(value / 2, quotePrice) },
    ],
    valueUsd: fixed(value, 2),
    order: null,
  });
  const one = (value: number, symbol: string, price: number, order: NonNullable<Detail>['order'] = null): Detail => ({
    amounts: [{ symbol, amount: amount(value, price) }],
    valueUsd: fixed(value, 2),
    order,
  });
  const marketCap = priceUsd * Number(pool.circulatingSupply);
  // A transaction's hash on an EVM chain, its signature (base58) on Solana.
  const tx = (index: number, step: number) =>
    evm
      ? `0x${hash(`${subject}-${index}-${step}`, '0123456789abcdef', 64)}`
      : hash(`${subject}-${index}-${step}`, '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 88);
  const position = positionId ?? subject;
  const plan: {
    kind: Operation['kind'];
    summary: string;
    subject: string;
    detail: Detail;
    failed?: boolean;
    open?: boolean;
  }[] = [
    {
      kind: 'limit-order',
      summary: `Limit buy ${pool.base.symbol} with $${usd(5)} at -5% market cap`,
      subject,
      detail: one(dollars(5), pool.quote.symbol, quotePrice, {
        side: 'buy',
        target: 'market-cap',
        atUsd: fixed(marketCap * 0.95, 2),
      }),
      open: true,
    },
    { kind: 'claim-fees', summary: `Claim fees of ${pair}`, subject: position, detail: both(12.4) },
    { kind: 'remove', summary: `Remove 25% of ${pair}`, subject: position, detail: both(dollars(0)) },
    {
      kind: 'limit-order',
      summary: `Limit sell ${pool.base.symbol} for $${usd(1)} at +8%`,
      subject,
      detail: one(dollars(1), pool.base.symbol, priceUsd, {
        side: 'sell',
        target: 'price',
        atUsd: fixed(priceUsd * 1.08, priceUsd < 1 ? 10 : 4),
      }),
    },
    {
      kind: 'zap',
      summary: `Zap $${usd(2)} into ${pair}`,
      subject,
      detail: one(dollars(2), 'USDC', 1),
      failed: evm,
    },
    { kind: 'add', summary: `Add $${usd(3)} to ${pair}`, subject: position, detail: both(dollars(3)) },
    { kind: 'rebalance', summary: `Rebalance ${pair}`, subject: position, detail: both(dollars(6)) },
    { kind: 'zap', summary: `Zap $${usd(4)} into ${pair}`, subject, detail: one(dollars(4), 'USDC', 1) },
  ];
  // A pool with no price grid (v2, CPMM) pays its fees into the liquidity: nothing to claim and no range to rebalance.
  const fits = (kind: Operation['kind']) => pool.spacing !== null || (kind !== 'claim-fees' && kind !== 'rebalance');
  return plan
    .filter((item) => fits(item.kind))
    .map((item, index) => {
      const at = Math.floor(now) - (index + 1) * 50_000 - (Number(seed.slice(4)) % 3600);
      // A failed one stops at its second step: the first stands, the ones after never ran.
      const steps: Operation['steps'] = stepsOf({ kind: item.kind, chain: pool.identity.chain }).map((step, place) => ({
        step,
        status: item.failed ? (place === 0 ? 'done' : place === 1 ? 'failed' : 'waiting') : 'done',
        txHash: item.failed && place > 1 ? null : tx(index, place),
      }));
      return {
        id: `op-past-${hash(`${subject}-${index}`, '0123456789abcdefghijklmnopqrstuvwxyz', 14)}`,
        kind: item.kind,
        subjects: [item.subject],
        chain: pool.identity.chain,
        summary: item.summary,
        detail: item.detail,
        steps,
        // An open limit order is placed and still resting: confirmed, not yet filled.
        status: item.failed ? 'failed' : item.open ? 'confirmed' : 'finalized',
        txHash: tx(index, item.failed ? 1 : Math.max(steps.length - 1, 0)),
        confirmations: item.failed ? 0 : 1,
        required: 1,
        includedAt: item.failed ? null : String(300_000_000 + at),
        error: item.failed
          ? {
              code: 'reverted',
              message: 'The swap reverted: the price moved past your slippage. The steps before it stand',
            }
          : null,
        source: 'preview',
        submittedAt: at,
        updatedAt: at + 8,
      };
    });
};

/**
 * `GET /v1/operations`: the operations this mock accepted, newest first, of a kind, a subject or a pool when asked.
 * A pool's operations are those on the pool and on the account's positions in it. A pool's history starts with a
 * few past ones, so it is not empty on a first visit.
 */
export const listOperations = (
  market: readonly PoolDefinition[],
  positions: () => readonly { id: string; pool: PoolDefinition }[],
  params: URLSearchParams,
  scenario: Scenario,
  now: number,
): MockResponse => {
  if (scenario === 'error-500') return error(500, 'internal', 'The API failed.');
  const parsed = operationListQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success)
    return error(400, 'bad_request', 'A kind of operation, a subject, a pool and a limit of 1 to 50.');
  const { kind, subject, pool: poolKey, limit } = parsed.data;
  // The account's positions in the pool count as the pool's.
  const own = poolKey ? positions().filter((position) => keyOf(position.pool) === poolKey) : [];
  const inPool = (subjects: readonly string[]) =>
    subjects.some((item) => item === poolKey || own.some((position) => position.id === item));
  const wanted = (operation: Operation) =>
    (kind === undefined || operation.kind === kind) &&
    (subject === undefined || operation.subjects.includes(subject)) &&
    (poolKey === undefined || inPool(operation.subjects));
  const mine = [...accepted.values()].map((entry) => statusOf(entry, now, scenario));
  const pool = poolKey ? findPool(market, poolKey.split('/'))?.pool : undefined;
  const past = pool && scenario !== 'empty' ? pastOfPool(pool, own[0]?.id ?? null, now) : [];
  const items = [...mine, ...past]
    .map((operation) => withCancel(operation, now, scenario))
    .filter(wanted)
    .sort((a, b) => b.submittedAt - a.submittedAt)
    .slice(0, limit);
  return { status: 200, body: operationListSchema.parse({ items, asOf: Math.floor(now) }) };
};
