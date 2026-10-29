// `POST /v1/operations`, `GET /v1/operations` and `GET /v1/operations/{id}`: what the backend says of an operation the
// user confirmed, in the contract's shape. A sample: nothing is sent, and its status is a pure function of the time
// since it was accepted and the scenario, so a test reads the same answer twice. The client shows only what this
// says; it never finishes an operation by itself. The POST takes the contract's request of each kind; INTERIM: the
// mock then goes on as if the user confirmed and signed it, until the web shows the review and signs (web/13).

import {
  confirmRequestSchema,
  isFinal,
  type Operation,
  type OperationRequest,
  type OperationReview,
  type OperationStep,
  operationListQuerySchema,
  operationPageSchema,
  operationRequestSchema,
  operationSchema,
  type Subject,
  signingPlanSchema,
  submitTransactionSchema,
} from '@invictus/contracts';
import { subjectKey, subjectsOf } from '../../src/features/actions/model/subjects.ts';
import { fixed, quoteUsd, usdPriceAt } from '../data/pool-market.ts';
import type { PoolDefinition } from '../data/pools.ts';
import { WALLETS } from '../data/portfolio.ts';
import { toBaseUnits } from '../data/units.ts';
import { planOf, type Reviewed, reviewOf } from './operation-review.ts';
import { findPool } from './pool.ts';
import { error, type MockResponse, type Scenario } from './pools.ts';
import { spendStepUp } from './step-up.ts';
import { lookupToken, swapBlockOf } from './tokens.ts';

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
const STEPS: Partial<Record<Operation['kind'], readonly OperationStep[]>> = {
  zap: ['approve', 'swap', 'mint'],
  'create-position': ['approve', 'mint', 'fee'],
  add: ['approve', 'mint'],
  remove: ['withdraw', 'collect'],
  close: ['withdraw', 'collect'],
  'claim-fees': ['collect'],
  rebalance: ['withdraw', 'swap', 'mint'],
  'limit-order': ['approve', 'order'],
};
const stepsOf = (request: Pick<Accepted, 'kind' | 'chain'>): readonly OperationStep[] =>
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
  transfer: 'transfer',
  revoke: 'revocation',
};

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
/** The account's first wallet of a chain's family, as `family:address`, or null with no chain. */
const walletOn = (chain: string | null) => {
  if (chain === null) return null;
  const family = chain.startsWith('solana:') ? 'solana' : 'evm';
  const wallet = WALLETS.find((item) => item.family === family);
  return wallet ? `${family}:${wallet.address}` : null;
};

/** What the mock keeps of a request it accepted: what an operation of it says, read once from the request. */
type Accepted = {
  kind: Operation['kind'];
  subjects: Subject[];
  chain: string | null;
  wallet: string | null;
  summary: string;
  order?: { side: 'buy' | 'sell'; atUsd: string; inputBasis: 'price' | 'market-cap' };
  /** The slippage asked for, or null for a kind that has none. */
  slippage: string | null;
};
/**
 * An operation the mock took: under review until confirmed, then signed one transaction after another; `at` is when
 * the last one was signed, from which its status on chain moves.
 */
type Entry = {
  request: Accepted;
  id: string;
  key: string;
  created: number;
  at: number;
  review: OperationReview;
  confirmed: boolean;
  signed: number;
  abandoned: boolean;
};
type Held = readonly { id: string; pool: PoolDefinition }[];

const KIND_WORD: Record<Operation['kind'], string> = {
  zap: 'Zap into',
  'create-position': 'Create a position in',
  add: 'Add to',
  remove: 'Remove from',
  close: 'Close',
  'claim-fees': 'Claim fees of',
  rebalance: 'Rebalance',
  swap: 'Swap in',
  'limit-order': 'Limit order in',
  'cancel-order': 'Cancel an order',
  'create-pool': 'Create a pool',
  send: 'Send',
  transfer: 'Transfer',
  distribute: 'Distribute',
  consolidate: 'Consolidate',
  bridge: 'Bridge',
  revoke: 'Revoke an approval',
};

/**
 * What an operation of a request says, as the server composes it: its chain from the request or from the positions
 * it acts on, its wallet, a summary in words, and a limit order's side and price.
 */
const acceptedOf = (request: OperationRequest, market: readonly PoolDefinition[], held: Held): Accepted => {
  const pairOf = (pool: PoolDefinition) => `${pool.base.symbol} / ${pool.quote.symbol}`;
  const byKey = (identity: { chain: string; poolKey: { value: string } }) =>
    market.find(
      (pool) => pool.identity.chain === identity.chain && pool.identity.poolKey.value === identity.poolKey.value,
    );
  const positions = subjectsOf(request).flatMap((subject) =>
    subject.type === 'position' ? held.filter((position) => position.id === subject.id) : [],
  );
  const chains = new Set(positions.map((position) => position.pool.identity.chain));
  const onPool = 'pool' in request && 'poolKey' in request.pool ? byKey(request.pool) : undefined;
  const chain =
    'pool' in request
      ? request.pool.chain
      : 'chain' in request
        ? request.chain
        : 'fromChain' in request
          ? request.fromChain
          : chains.size === 1
            ? ([...chains][0] ?? null)
            : null;
  const subject = onPool
    ? ` ${pairOf(onPool)}`
    : positions[0] && positions.length === 1
      ? ` ${pairOf(positions[0].pool)}`
      : '';
  return {
    kind: request.kind,
    subjects: subjectsOf(request),
    chain,
    // An action on positions signs with the account's wallet of their chain's family, as the server reads it.
    wallet: 'wallet' in request ? request.wallet : 'fromWallet' in request ? request.fromWallet : walletOn(chain),
    slippage: 'slippage' in request ? request.slippage : null,
    summary: `${KIND_WORD[request.kind]}${subject}`.slice(0, 200),
    ...(request.kind === 'limit-order'
      ? { order: { side: request.side, atUsd: request.target.atUsd, inputBasis: request.inputBasis } }
      : {}),
  };
};
const accepted = new Map<string, Entry>();
const byKey = new Map<string, string>();

const hash = (text: string, alphabet: string, length: number) => {
  let seed = [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 2_147_483_647, 7);
  return Array.from({ length }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return alphabet[seed % alphabet.length];
  }).join('');
};

type Order = NonNullable<Operation['order']>;
/**
 * An operation as the mock builds it, its kind and order not yet tied together: each answer is checked by
 * `operationSchema` (a limit order has its order, no other kind has one) before it leaves.
 */
type Draft = Omit<Operation, 'kind' | 'order'> & { kind: Operation['kind']; order: Order | null };
const PLACED = new Set(['confirmed', 'finalized']);
/** A limit order is `unplaced` until its placement is included on chain. */
const placed = (operation: Draft): Draft =>
  operation.order && !PLACED.has(operation.status) && operation.order.state === 'resting'
    ? { ...operation, order: { ...operation.order, state: 'unplaced' } }
    : operation;

/** What every state of an accepted operation shares. */
const baseOf = (entry: Entry, now: number, state: Order['state'] = 'resting') => {
  const { request } = entry;
  const order = request.order ? { state, filledPercent: '0', ...request.order } : null;
  return {
    id: entry.id,
    kind: request.kind,
    subjects: request.subjects,
    chain: request.chain,
    wallet: request.wallet,
    review: null,
    awaiting: null,
    summary: request.summary,
    // What it moved is composed by the server from the decoded transaction; the mock decodes nothing.
    detail: null,
    order,
    source: 'chain' as const,
    createdAt: Math.floor(entry.created),
    submittedAt: entry.signed > 0 ? Math.floor(entry.at) : null,
    updatedAt: Math.floor(now),
  };
};

/**
 * An operation of several transactions as it stands: each step pending for `STEP_S` and then done, one after another;
 * in the failing scenario its second step fails and those after it never start, and in the dropping one the step
 * pending at the deadline is dropped.
 */
const stepped = (entry: Entry, steps: readonly OperationStep[], now: number, scenario: Scenario): Draft => {
  const elapsed = now - entry.at;
  const at = Math.min(steps.length, Math.floor(elapsed / STEP_S));
  const stuck = scenario === 'operations-stuck' ? Math.min(1, steps.length - 1) : null;
  const failing =
    scenario === 'operations-fail' ? Math.min(1, steps.length - 1) : scenario === 'operations-drop' ? 0 : null;
  const reached = Math.min(at, stuck ?? steps.length, failing ?? steps.length);
  const hashOf = (index: number) => `0x${hash(`${entry.id}-${index}`, '0123456789abcdef', 64)}`;
  const ended = failing !== null && at > failing;
  const rows = steps.map((step, index) => ({
    index,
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
  const base = { ...baseOf(entry, now), steps: rows, txHash: last?.txHash ?? null, includedAt: null };
  if (failed && scenario === 'operations-drop')
    return {
      ...base,
      status: 'dropped',
      confirmations: null,
      error: { code: 'deadline', message: `The ${STEP_WORD[failed.step]} was not included before its deadline` },
    };
  if (failed)
    return {
      ...base,
      status: 'failed',
      confirmations: null,
      error: {
        code: 'reverted',
        message: `The ${STEP_WORD[failed.step]} reverted: the price moved past your slippage. The steps before it stand`,
      },
    };
  if (reached < steps.length)
    return { ...base, status: reached === 0 ? 'submitted' : 'pending', confirmations: null, error: null };
  return {
    ...base,
    // A limit order placed rests on the book, open: the mock never fills it.
    status: entry.request.kind === 'limit-order' ? 'confirmed' : 'finalized',
    confirmations: 1,
    includedAt: String(300_000_000 + Math.floor(entry.at)),
    error: null,
  };
};

/**
 * The operation as it stands `now` seconds (fractional) after the epoch, in the scenario chosen: under review with
 * its review until every transaction is signed, `abandoned` once the user closed the review, then as the chain says.
 */
const statusOf = (entry: Entry, now: number, scenario: Scenario): Draft => {
  const count = entry.review.transactions.length;
  if (entry.abandoned || entry.signed < count) {
    const base = baseOf(entry, now);
    const unplaced = base.order ? { ...base.order, state: 'unplaced' as const } : null;
    return {
      ...base,
      order: unplaced,
      status: entry.abandoned ? 'abandoned' : entry.signed > 0 ? 'submitted' : 'review',
      review: entry.abandoned || entry.signed > 0 ? null : entry.review,
      awaiting: entry.confirmed && !entry.abandoned ? { index: entry.signed } : null,
      steps: [],
      txHash: null,
      confirmations: null,
      includedAt: null,
      error: null,
    };
  }
  return placed(builtOf(entry, now, scenario));
};

/** The operation as it stands, before a limit order's state follows its placement. */
const builtOf = (entry: Entry, now: number, scenario: Scenario): Draft => {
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
  const base = { ...baseOf(entry, now), steps: [], txHash, includedAt: null };
  if (elapsed < broadcastAfter) return { ...base, status: 'submitted', confirmations: null, error: null };
  // Left unclear: broadcast and never seen included, as when an RPC loses it; the client keeps watching.
  if (scenario === 'operations-stuck' || elapsed < includedAfter)
    return { ...base, status: 'pending', confirmations: null, error: null };
  if (scenario === 'operations-fail')
    return {
      ...base,
      status: 'failed',
      confirmations: null,
      error: { code: 'reverted', message: 'The price moved past your slippage before it was included' },
    };
  if (scenario === 'operations-drop')
    return {
      ...base,
      txHash: null,
      status: 'dropped',
      confirmations: null,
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
    confirmations: request.chain === null ? null : confirmations,
    includedAt: request.chain === null ? null : String(300_000_000 + Math.floor(entry.at)),
    error: null,
  };
};

/**
 * An open limit order taken off the book (owner, 2026-10-23): once a `cancel-order` naming it is included, the order
 * reads `dropped` with the code `cancelled`, and its order `cancelled`. Any other operation is as it stands.
 */
const withCancel = (operation: Draft, now: number, scenario: Scenario): Draft => {
  if (operation.kind !== 'limit-order' || operation.status !== 'confirmed' || !operation.order) return operation;
  const cancel = [...accepted.values()].find(
    (entry) =>
      entry.request.kind === 'cancel-order' &&
      entry.request.subjects.some((subject) => subject.type === 'operation' && subject.id === operation.id),
  );
  const cancelled = cancel ? statusOf(cancel, now, scenario).status : null;
  if (cancelled !== 'confirmed' && cancelled !== 'finalized') return operation;
  return {
    ...operation,
    status: 'dropped',
    order: { ...operation.order, state: 'cancelled' },
    updatedAt: Math.floor(now),
    error: { code: 'cancelled', message: 'Cancelled: nothing filled, and the tokens are back in your wallet' },
  };
};

/**
 * Accepts an operation. The same `Idempotency-Key` answers the operation it made the first time, so a request sent
 * twice changes nothing twice. A key is required, as on every route that changes something.
 */
export const submitOperation = (
  market: readonly PoolDefinition[],
  held: () => Held,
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
  if (!parsed.success) return error(400, 'bad_request', 'The operation is not one the API takes.');
  const positions = held();
  for (const subject of subjectsOf(parsed.data)) {
    if (subject.type === 'position' && !positions.some((position) => position.id === subject.id))
      return error(404, 'not_found', 'No position of this account has that id.');
    if (subject.type === 'operation' && accepted.get(subject.id)?.request.kind !== 'limit-order')
      return error(404, 'not_found', 'No limit order of this account has that id.');
  }
  if (parsed.data.kind === 'swap') {
    const swap = parsed.data;
    const acknowledged = new Set((swap.acknowledgedUnverified ?? []).map((ref) => ref.toLowerCase()));
    for (const ref of [swap.pay, swap.receive]) {
      if (!ref || ref === 'native') continue;
      const found = lookupToken(market, swap.pool.chain, ref, now);
      if (!found) return error(422, 'token_not_found', 'No token is at an address of the swap.');
      if (found.tier !== null) continue;
      // Off the registry: refused unless the user acknowledged it, and even then when its security is not clear.
      if (!acknowledged.has(ref.toLowerCase()))
        return error(422, 'unverified_token', `${found.token.symbol} is not verified; confirm it to swap it.`);
      const block = swapBlockOf(found);
      if (block) return error(422, 'blocked', block);
    }
  }
  const request = acceptedOf(parsed.data, market, positions);
  if (parsed.data.kind === 'cancel-order') {
    const order = accepted.get(parsed.data.operationId);
    if (order) {
      request.chain = order.request.chain;
      request.wallet = order.request.wallet;
    }
  }
  const id = `op-${hash(key, '0123456789abcdefghijklmnopqrstuvwxyz', 20)}`;
  const entry: Entry = {
    request,
    id,
    key,
    created: now,
    at: now,
    review: reviewOf(reviewedOf(request, id), now),
    confirmed: false,
    signed: 0,
    abandoned: false,
  };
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

/** What the review and the plan of an accepted operation are built from. */
const reviewedOf = (request: Accepted, id: string): Reviewed => {
  const [, address = ''] = (request.wallet ?? '').split(/:(.*)/s);
  return {
    id,
    kind: request.kind,
    chain: request.chain ?? (request.wallet?.startsWith('solana:') ? SOLANA : 'eip155:1'),
    address,
    slippage: request.slippage,
    steps: stepsOf(request),
  };
};

/**
 * `POST /v1/operations/{id}/confirm`: the user's one confirmation. It must name the review it confirms and tick every
 * acknowledgement; a blocked review, or one that asks a step-up without it, is refused. Answers what to sign by when.
 */
export const confirmOperation = (id: string, body: unknown, now: number): MockResponse => {
  const entry = accepted.get(id);
  if (!entry || entry.abandoned) return error(404, 'not_found', 'No open review of this account has that id.');
  if (entry.signed > 0) return error(409, 'already_confirmed', 'This operation is signed already.');
  const parsed = confirmRequestSchema.safeParse(body);
  if (!parsed.success) return error(400, 'bad_request', 'A confirmation names its review and its acknowledgements.');
  const { review } = entry;
  if (parsed.data.reviewHash !== review.hash) return error(409, 'review_changed', 'The review changed; read it again.');
  if (review.blocks.length > 0) return error(422, 'blocked', review.blocks[0]?.reason ?? 'The operation is blocked.');
  if (review.acknowledgements.some((item) => !parsed.data.acknowledged.includes(item.id)))
    return error(422, 'acknowledgement_missing', 'Every acknowledgement of the review must be ticked.');
  if (review.stepUpRequired && !spendStepUp(parsed.data.stepUpId, { action: 'send', operationId: id }, now))
    return error(403, 'step_up_required', 'This operation asks a step-up first.');
  entry.confirmed = true;
  const plan = planOf(reviewedOf(entry.request, entry.id), review, now);
  return { status: 200, body: signingPlanSchema.parse({ operation: statusOf(entry, now, 'healthy'), ...plan }) };
};

/**
 * `POST /v1/operations/{id}/transactions/{index}`: the signed bytes of one step, in order. The same bytes again are one
 * submission; once every step is in, the operation goes to the chain.
 */
export const submitTransaction = (id: string, index: number, body: unknown, scenario: Scenario, now: number) => {
  const entry = accepted.get(id);
  if (!entry || entry.abandoned) return error(404, 'not_found', 'No operation of this account has that id.');
  const parsed = submitTransactionSchema.safeParse(body);
  if (!parsed.success) return error(400, 'bad_request', 'A step is its signed bytes or the hash a wallet sent.');
  if (!entry.confirmed) return error(409, 'not_confirmed', 'The operation is not confirmed yet.');
  if (index < entry.signed) return { status: 202, body: operationSchema.parse(statusOf(entry, now, scenario)) };
  if (index !== entry.signed) return error(409, 'out_of_order', 'Steps are signed one after another.');
  entry.signed += 1;
  if (entry.signed === entry.review.transactions.length) entry.at = now;
  return { status: 202, body: operationSchema.parse(statusOf(entry, now, scenario)) };
};

/** `DELETE /v1/operations/{id}`: closes a review that was never signed. */
export const abandonOperation = (id: string): MockResponse => {
  const entry = accepted.get(id);
  if (!entry) return error(404, 'not_found', 'No operation of this account has that id.');
  if (entry.signed > 0) return error(409, 'already_signed', 'A step was signed; the operation goes on.');
  entry.abandoned = true;
  return { status: 204, body: null };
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

type Detail = NonNullable<Operation['detail']>;

/** Dollar amounts the past actions of a pool were made of, picked by the pool's key. */
const PAST_USD = [50, 120, 250, 500, 1000, 2500];

/**
 * What a pool's history starts with, before anything sent in this tab (owner, 2026-10-22: zaps, position actions and
 * limit orders together): past operations, about a day apart, the newest a limit order still open. On an EVM chain
 * the first zap failed at its swap, so the history shows how a failure reads.
 */
const pastOfPool = (pool: PoolDefinition, positionId: string | null, now: number): Draft[] => {
  const key = keyOf(pool);
  const poolSubject: Subject = { type: 'pool', id: key };
  const pair = `${pool.base.symbol} / ${pool.quote.symbol}`;
  const evm = pool.identity.chain.startsWith('eip155:');
  const seed = hash(key, '0123456789', 8);
  const dollars = (index: number) => PAST_USD[(Number(seed[index]) + index) % PAST_USD.length] ?? 100;
  const usd = (index: number) => dollars(index).toLocaleString('en-US');
  const priceUsd = Number(usdPriceAt(pool, now));
  const quotePrice = Number(quoteUsd(pool));
  const at = (value: number) => ({ status: 'exact' as const, value: fixed(value, 2), observedAt: Math.floor(now) });
  // A change of a token: negative went out of the wallet, positive came in.
  const moved = (token: PoolDefinition['base'], value: number, price: number, sign: -1 | 1) => {
    const units = toBaseUnits(value / price, token.decimals);
    return { token, units: sign < 0 && units !== '0' ? `-${units}` : units };
  };
  // What a row moves: both tokens, half of the worth each, or one token for all of it.
  const both = (value: number, sign: -1 | 1): Detail => ({
    amounts: [moved(pool.base, value / 2, priceUsd, sign), moved(pool.quote, value / 2, quotePrice, sign)],
    valueUsd: at(value),
  });
  const one = (value: number, token: PoolDefinition['base'], price: number): Detail => ({
    amounts: [moved(token, value, price, -1)],
    valueUsd: at(value),
  });
  // A transaction's hash on an EVM chain, its signature (base58) on Solana.
  const tx = (index: number, step: number) =>
    evm
      ? `0x${hash(`${key}-${index}-${step}`, '0123456789abcdef', 64)}`
      : hash(`${key}-${index}-${step}`, '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 88);
  const position: Subject = positionId ? { type: 'position', id: positionId } : poolSubject;
  const plan: {
    kind: Operation['kind'];
    summary: string;
    subject: Subject;
    detail: Detail;
    order?: Omit<Order, 'state' | 'filledPercent'>;
    failed?: boolean;
    open?: boolean;
  }[] = [
    {
      kind: 'limit-order',
      summary: `Limit buy ${pool.base.symbol} with $${usd(5)} at -5% market cap`,
      subject: poolSubject,
      detail: one(dollars(5), pool.quote, quotePrice),
      // The stored target is a price: a market cap 5% lower is the price 5% lower (GAP-028).
      order: { side: 'buy', atUsd: fixed(priceUsd * 0.95, priceUsd < 1 ? 12 : 6), inputBasis: 'market-cap' },
      open: true,
    },
    { kind: 'claim-fees', summary: `Claim fees of ${pair}`, subject: position, detail: both(12.4, 1) },
    { kind: 'remove', summary: `Remove 25% of ${pair}`, subject: position, detail: both(dollars(0), 1) },
    {
      kind: 'limit-order',
      summary: `Limit sell ${pool.base.symbol} for $${usd(1)} at +8%`,
      subject: poolSubject,
      detail: one(dollars(1), pool.base, priceUsd),
      order: { side: 'sell', atUsd: fixed(priceUsd * 1.08, priceUsd < 1 ? 12 : 6), inputBasis: 'price' },
    },
    {
      kind: 'zap',
      summary: `Zap $${usd(2)} into ${pair}`,
      subject: poolSubject,
      detail: one(dollars(2), pool.quote, quotePrice),
      failed: evm,
    },
    { kind: 'add', summary: `Add $${usd(3)} to ${pair}`, subject: position, detail: both(dollars(3), -1) },
    { kind: 'rebalance', summary: `Rebalance ${pair}`, subject: position, detail: both(dollars(6), -1) },
    {
      kind: 'zap',
      summary: `Zap $${usd(4)} into ${pair}`,
      subject: poolSubject,
      detail: one(dollars(4), pool.quote, quotePrice),
    },
  ];
  // A pool with no price grid (v2, CPMM) pays its fees into the liquidity: nothing to claim and no range to rebalance.
  const fits = (kind: Operation['kind']) => pool.spacing !== null || (kind !== 'claim-fees' && kind !== 'rebalance');
  return plan
    .filter((item) => fits(item.kind))
    .map((item, index): Draft => {
      const time = Math.floor(now) - (index + 1) * 50_000 - (Number(seed.slice(4)) % 3600);
      // A failed one stops at its second step: the first stands, the ones after never ran.
      const steps: Operation['steps'] = stepsOf({ kind: item.kind, chain: pool.identity.chain }).map((step, place) => ({
        index: place,
        step,
        status: item.failed ? (place === 0 ? 'done' : place === 1 ? 'failed' : 'waiting') : 'done',
        txHash: item.failed && place > 1 ? null : tx(index, place),
      }));
      return {
        id: `op-past-${hash(`${key}-${index}`, '0123456789abcdefghijklmnopqrstuvwxyz', 14)}`,
        kind: item.kind,
        subjects: [item.subject],
        chain: pool.identity.chain,
        wallet: null,
        review: null,
        awaiting: null,
        summary: item.summary,
        detail: item.detail,
        steps,
        order: item.order
          ? { state: item.open ? 'resting' : 'filled', filledPercent: item.open ? '0' : '100', ...item.order }
          : null,
        // An open limit order is placed and still resting: confirmed, not yet filled.
        status: item.failed ? 'failed' : item.open ? 'confirmed' : 'finalized',
        txHash: tx(index, item.failed ? 1 : Math.max(steps.length - 1, 0)),
        confirmations: item.failed ? null : 1,
        includedAt: item.failed ? null : String(300_000_000 + time),
        error: item.failed
          ? {
              code: 'reverted',
              message: 'The swap reverted: the price moved past your slippage. The steps before it stand',
            }
          : null,
        source: 'chain',
        createdAt: time,
        submittedAt: time,
        updatedAt: time + 8,
      };
    });
};

/**
 * `GET /v1/operations`: the operations this mock accepted, newest first, of a kind or a subject (`type:id`) when
 * asked. A pool's subject also matches the account's positions in it, and its history starts with a few past
 * operations, so it is not empty on a first visit. One page: the mock keeps few enough to answer at once.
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
  if (!parsed.success) return error(400, 'bad_request', 'A kind of operation, a subject as type:id and a limit.');
  const { kind, subject, status, limit } = parsed.data;
  const poolKey = subject?.startsWith('pool:') ? subject.slice('pool:'.length) : undefined;
  // The account's positions in the pool count as the pool's.
  const own = poolKey ? positions().filter((position) => keyOf(position.pool) === poolKey) : [];
  const keys = new Set([...(subject ? [subject] : []), ...own.map((position) => `position:${position.id}`)]);
  const wanted = (operation: Draft) =>
    (kind === undefined || operation.kind === kind) &&
    (subject === undefined || operation.subjects.some((item) => keys.has(subjectKey(item)))) &&
    (status === undefined || (status === 'final') === isFinal(operation.status));
  const mine = [...accepted.values()].map((entry) => statusOf(entry, now, scenario));
  const pool = poolKey ? findPool(market, poolKey.split('/'))?.pool : undefined;
  const past = pool && scenario !== 'empty' ? pastOfPool(pool, own[0]?.id ?? null, now) : [];
  const items = [...mine, ...past]
    .map((operation) => withCancel(operation, now, scenario))
    .filter(wanted)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
  return { status: 200, body: operationPageSchema.parse({ items, nextCursor: null, asOf: Math.floor(now) }) };
};
