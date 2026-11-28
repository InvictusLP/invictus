import { handler } from '../../http/bind.ts';
import { AppError } from '../../http/problem.ts';

const LOCK = `SELECT status FROM execution.operations WHERE public_id = $1 FOR UPDATE`;
const CLOSE = `UPDATE execution.operations SET status = 'abandoned', finished_at = now(), updated_at = now()
  WHERE public_id = $1 RETURNING id`;
const RELEASE = `UPDATE execution.reservations SET released_at = now() WHERE operation_id = $1 AND released_at IS NULL`;

/**
 * Ends a review that was never signed: the operation becomes `abandoned` and whatever it held for the account is
 * released, in one transaction with the row locked, so a confirm that races it sees one or the other. Closing one that
 * is already closed (`abandoned` or `expired`) changes nothing and answers the same. Once the operation left review
 * (a step was signed or sent) it is 409 `operation_signed`; another account's, or none, is 404.
 */
export const abandonOperation = handler('abandonOperation', async (_ctx, { path }, call): Promise<undefined> => {
  await call.db(call.principal(), async (client) => {
    const found = (await client.query<{ status: string }>(LOCK, [path.id])).rows[0];
    if (!found) throw new AppError(404, 'not_found', 'Not found');
    if (found.status === 'abandoned' || found.status === 'expired') return;
    if (found.status !== 'review')
      throw new AppError(409, 'operation_signed', 'A step of this operation was already signed');
    const closed = (await client.query<{ id: string }>(CLOSE, [path.id])).rows[0];
    if (closed) await client.query(RELEASE, [closed.id]);
  });
});
