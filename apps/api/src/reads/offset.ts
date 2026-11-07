import { AppError } from '../http/problem.ts';

const OFFSET = /^\d{1,4}$/;

/** Where a page starts: the offset its cursor carries, 0 without one. A cursor that is not an offset is 400. */
export function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!OFFSET.test(cursor)) throw new AppError(400, 'invalid_cursor', 'Invalid cursor');
  return Number(cursor);
}
