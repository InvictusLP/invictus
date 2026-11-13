import { FINAL_STATUSES, type Subject } from '@invictus/contracts';
import type { PrivateClient } from '../../auth/db.ts';
import { handler, type Output } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';
import { addressText } from '../../reads/address.ts';
import { wireChain } from '../../reads/chain.ts';
import { offsetOf } from '../../reads/offset.ts';
import { accountWalletOf, type Vm, type WalletRow } from '../../reads/wallet.ts';

type Operation = Output<'getOperation'>;

type OperationRow = WalletRow & {
  id: string;
  public_id: string;
  kind: Operation['kind'];
  caip2: string | null;
  status: Operation['status'];
  summary: string;
  review: Operation['review'];
  error: { code?: string; message?: string } | null;
  created: string;
  updated: string;
  submitted: string | null;
  wallet_vm: Vm;
  wallet_address: Buffer;
};
type StepRow = {
  operation_id: string;
  idx: number;
  kind: Operation['steps'][number]['step'];
  status: Operation['steps'][number]['status'];
  caip2: string;
  tx_hash: Buffer | null;
  included_block: string | null;
  outcome: string | null;
};
type SubjectRow = { operation_id: string; kind: Subject['type']; ref: string };

const OPERATION_COLUMNS = `o.id, o.public_id, o.kind, ch.caip2, o.status, o.summary, o.review, o.error,
  extract(epoch FROM o.created_at)::bigint::text AS created, extract(epoch FROM o.updated_at)::bigint::text AS updated,
  (SELECT extract(epoch FROM min(a.first_sent_at))::bigint::text FROM execution.attempts a
    JOIN execution.steps s ON s.id = a.step_id WHERE s.operation_id = o.id) AS submitted,
  w.vm AS wallet_vm, w.address AS wallet_address, w.vm, w.address, w.kind AS wallet_kind, w.label, w.privy_wallet_id`;
const OPERATION_JOINS = `FROM execution.operations o
  JOIN wallet.wallets w ON w.id = o.wallet_id AND w.principal_id = o.principal_id
  LEFT JOIN network.chains ch ON ch.chain_no = o.chain_no`;

const FINAL = FINAL_STATUSES as readonly string[];

/** A transaction hash as its chain writes it: `0x` hex on an EVM chain, base58 for a Solana signature. */
const hashText = (caip2: string, bytes: Buffer): string =>
  caip2.startsWith('solana:') ? addressText(caip2, bytes) : `0x${bytes.toString('hex')}`;

/** `LIKE` pattern text that matches `text` literally. */
const literal = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

/**
 * Steps with each one's latest attempt (the newest id), and subjects, of the operations on a page, in two statements
 * whatever the page holds. Row-level security keeps both to the account's own rows.
 */
async function details(client: PrivateClient, ids: readonly string[]) {
  if (ids.length === 0) return { steps: [] as StepRow[], subjects: [] as SubjectRow[] };
  const steps = await client.query<StepRow>(
    `SELECT s.operation_id, s.idx, s.kind, s.status, ch.caip2, a.tx_hash, a.included_block::text AS included_block,
       a.outcome
     FROM execution.steps s
     JOIN network.chains ch ON ch.chain_no = s.chain_no
     LEFT JOIN LATERAL (SELECT tx_hash, included_block, outcome FROM execution.attempts
       WHERE step_id = s.id ORDER BY id DESC LIMIT 1) a ON true
     WHERE s.operation_id = ANY($1) ORDER BY s.operation_id, s.idx`,
    [ids],
  );
  const subjects = await client.query<SubjectRow>(
    'SELECT operation_id, kind, ref FROM execution.operation_subjects WHERE operation_id = ANY($1) ORDER BY operation_id, kind, ref',
    [ids],
  );
  return { steps: steps.rows, subjects: subjects.rows };
}

/**
 * An operation as the account sees it. Only what is stored is said: `confirmations` and `detail` are null (no signal is
 * stored for either), `awaiting` is the first step still waiting for signed bytes while the operation is open, `txHash`
 * and `includedAt` are those of the latest attempt of the last step that has one. A limit order is refused as a fault:
 * its order is not stored in a form this read can state, and a guess would be an invented value.
 */
function operationOf(row: OperationRow, steps: readonly StepRow[], subjects: readonly SubjectRow[]): Operation {
  if (row.kind === 'limit-order') throw new Error('A limit order operation has no read yet');
  const mine = steps.filter((step) => step.operation_id === row.id);
  const last = [...mine].reverse().find((step) => step.tx_hash !== null);
  const open = row.status === 'submitted' || row.status === 'pending';
  const waiting = open ? mine.find((step) => step.status === 'waiting') : undefined;
  return {
    id: row.public_id,
    kind: row.kind,
    subjects: subjects
      .filter((subject) => subject.operation_id === row.id)
      .map((subject) => ({ type: subject.kind, id: subject.ref })),
    chain: row.caip2 === null ? null : wireChain(row.caip2),
    wallet: accountWalletOf(row).id,
    status: row.status,
    review: row.status === 'review' ? row.review : null,
    awaiting: waiting ? { index: waiting.idx } : null,
    txHash: last?.tx_hash ? hashText(last.caip2, last.tx_hash) : null,
    confirmations: null,
    includedAt: last?.included_block ?? null,
    summary: row.summary,
    detail: null,
    steps: mine.map((step) => ({
      index: step.idx,
      step: step.kind,
      status: step.status,
      txHash: step.tx_hash ? hashText(step.caip2, step.tx_hash) : null,
    })),
    order: null,
    error: row.error?.code ? { code: row.error.code, message: (row.error.message ?? '').slice(0, 300) } : null,
    source: 'chain',
    createdAt: Number(row.created),
    submittedAt: row.submitted === null ? null : Number(row.submitted),
    updatedAt: Number(row.updated),
  } as Operation;
}

/** The account's operations, newest first, of a kind, a subject, or open or final status. */
export const listOperations = handler('listOperations', async ({ clock }, { query }, call) => {
  const offset = offsetOf(query.cursor);
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (text: string, value: unknown) => {
    values.push(value);
    return text.replace('?', `$${values.length}`);
  };
  if (query.kind) where.push(add('o.kind = ?', query.kind));
  if (query.status === 'final') where.push(add('o.status = ANY(?)', FINAL));
  if (query.status === 'open') where.push(add('NOT (o.status = ANY(?))', FINAL));
  if (query.subject) {
    const at = query.subject.indexOf(':');
    const type = query.subject.slice(0, at);
    const id = query.subject.slice(at + 1);
    // A pool also matches the account's positions in it: a position's id starts with its pool's.
    const positions = type === 'pool' ? add(` OR (s.kind = 'position' AND s.ref LIKE ?)`, `${literal(id)}:%`) : '';
    where.push(
      `EXISTS (SELECT 1 FROM execution.operation_subjects s WHERE s.operation_id = o.id
         AND ((s.kind = ${add('?', type)} AND s.ref = ${add('?', id)})${positions}))`,
    );
  }
  values.push(query.limit + 1, offset);
  const rows = await call.db(call.principal(), async (client) => {
    const found = await client.query<OperationRow>(
      `SELECT ${OPERATION_COLUMNS} ${OPERATION_JOINS}
       ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY o.created_at DESC, o.id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    const page = found.rows.slice(0, query.limit);
    return {
      found: found.rows,
      ...(await details(
        client,
        page.map((row) => row.id),
      )),
    };
  });
  const page = rows.found.slice(0, query.limit);
  return {
    items: page.map((row) => operationOf(row, rows.steps, rows.subjects)),
    nextCursor: rows.found.length > query.limit ? String(offset + query.limit) : null,
    asOf: Math.floor(clock.now() / 1000),
  };
});

/** One operation of the account with its steps and their latest attempts; another account's is 404. */
export const getOperation = handler('getOperation', async (_ctx, { path }, call) => {
  const found = await call.db(call.principal(), async (client) => {
    const row = (
      await client.query<OperationRow>(`SELECT ${OPERATION_COLUMNS} ${OPERATION_JOINS} WHERE o.public_id = $1`, [
        path.id,
      ])
    ).rows[0];
    return row && { row, ...(await details(client, [row.id])) };
  });
  if (!found) throw new AppError(404, 'not_found', 'Not found');
  return operationOf(found.row, found.steps, found.subjects);
});
