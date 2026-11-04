import { DECIMAL_PATTERN } from '@invictus/core';
import { z } from 'zod';

/** The type a cursor's sort value is read back as. */
export type CursorType = 'numeric' | 'timestamptz';

const BIGINT_MAX = 9223372036854775807n;
/** Postgres writes a `timestamptz` as `2026-11-04 10:00:00.123456+00`. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/;

const wireSchema = z.tuple([
  z.string().max(32),
  z.string().max(64).nullable(),
  z
    .string()
    .regex(/^\d{1,19}$/)
    .refine((id) => BigInt(id) <= BIGINT_MAX),
]);

/** Where the next page starts: the last row's sort value (null for a missing figure) and its pool id. */
export type Cursor = { readonly value: string | null; readonly id: string };

/** The cursor of the page after `last`, bound to the sort it was handed out for. */
export const encodeCursor = (sort: string, { value, id }: Cursor): string =>
  Buffer.from(JSON.stringify([sort, value, id])).toString('base64url');

/**
 * The cursor a page handed out for this sort, or undefined for text that is not one: another sort's cursor, a value
 * that is not of the sort's type, an id past `bigint`. The caller answers 400, so the query never sees such a value.
 */
export function decodeCursor(text: string, sort: string, type: CursorType): Cursor | undefined {
  try {
    const parsed = wireSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    if (!parsed.success) return undefined;
    const [cursorSort, value, id] = parsed.data;
    const typed = value === null || (type === 'numeric' ? DECIMAL_PATTERN.test(value) : TIMESTAMP.test(value));
    return cursorSort === sort && typed ? { value, id } : undefined;
  } catch {
    return undefined;
  }
}
