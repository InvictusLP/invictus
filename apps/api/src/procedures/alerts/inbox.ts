import type { InboxPage } from '@invictus/contracts';
import { handler } from '../../http/bind.ts';
import { offsetOf } from '../../reads/offset.ts';
import { subjectOf } from './kinds.ts';

type Row = {
  id: string;
  kind: InboxPage['items'][number]['kind'];
  title: string;
  subject: string | null;
  href: string | null;
  at: string;
  read: boolean;
};

/** Where a notification with no usable link leads: the web's own alerts page. */
const FALLBACK_HREF = '/alerts';
// Keep the path-only contract, but resolve as the browser does before serving untrusted text.
const internal = (href: string | null, webOrigin: string): string => {
  const candidate = href?.slice(0, 300);
  if (!candidate || !/^\/(?!\/)/.test(candidate)) return FALLBACK_HREF;
  try {
    const parsed = new URL(candidate, webOrigin);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    // Normalization can produce a network-path reference; never return one as a relative link.
    return parsed.origin === webOrigin && /^\/(?!\/)/.test(path) && path.length <= 300 ? path : FALLBACK_HREF;
  } catch {
    return FALLBACK_HREF;
  }
};

// Notification ownership is users.principals.id, the UUID carried by the authenticated session.
const OWNED = "principal_id = nullif(current_setting('app.principal_id', true), '')::uuid";
const UNREAD = `SELECT count(*)::int AS n FROM alert.notifications WHERE ${OWNED} AND read_at IS NULL`;

/** The account's notifications, newest first, with how many are unread. */
export const listInbox = handler('listInbox', async ({ clock, webOrigin }, { query }, call) => {
  const offset = offsetOf(query.cursor);
  const { rows, unread } = await call.db(call.principal(), async (client) => ({
    rows: (
      await client.query<Row>(
        `SELECT public_id AS id, kind, title, subject, href, extract(epoch FROM created_at)::bigint::text AS at,
                read_at IS NOT NULL AS read
         FROM alert.notifications WHERE ${OWNED} AND ($1::boolean IS NOT TRUE OR read_at IS NULL)
         ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
        [query.unread === 'true', query.limit + 1, offset],
      )
    ).rows,
    unread: Number((await client.query<{ n: number }>(UNREAD)).rows[0]?.n),
  }));
  return {
    items: rows.slice(0, query.limit).map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      subject: subjectOf(row.subject),
      href: internal(row.href, webOrigin),
      at: Number(row.at),
      read: row.read,
    })),
    unread,
    nextCursor: rows.length > query.limit ? String(offset + query.limit) : null,
    asOf: Math.floor(clock.now() / 1000),
  };
});

/** Marks some notifications read, or all of them; reading again changes nothing. Answers how many are still unread. */
export const markInboxRead = handler('markInboxRead', async (_ctx, { body }, call) =>
  call.db(call.principal(), async (client) => {
    await client.query(
      `UPDATE alert.notifications SET read_at = now()
       WHERE ${OWNED} AND read_at IS NULL AND ($1::text[] IS NULL OR public_id = ANY($1))`,
      ['ids' in body ? body.ids : null],
    );
    return { unread: Number((await client.query<{ n: number }>(UNREAD)).rows[0]?.n) };
  }),
);
