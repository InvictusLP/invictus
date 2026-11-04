import { z } from 'zod';

const cursorSchema = z.tuple([z.string().max(64).nullable(), z.string().regex(/^\d{1,19}$/)]);

/** Where the next page starts: the last row's sort value (null for a missing figure) and its pool id. */
export type Cursor = z.infer<typeof cursorSchema>;

export const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');

/** The cursor a page handed out, or undefined for text that is not one; the caller answers 400, never guesses. */
export function decodeCursor(text: string): Cursor | undefined {
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
