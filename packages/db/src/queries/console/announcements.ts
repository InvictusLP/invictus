import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;

export class AnnouncementError extends Error {
  readonly code: 'not_found' | 'state';
  constructor(code: AnnouncementError['code']) {
    super(code);
    this.name = 'AnnouncementError';
    this.code = code;
  }
}

export type Slide = Readonly<{
  title: string;
  body: string;
  link: Readonly<{ label: string; url: string }> | null;
}>;

export type AnnouncementRow = Readonly<{
  id: string;
  publicId: string;
  releaseVersion: string;
  publishedAt: Date | null;
  slides: number;
}>;

/** The announcements, drafts first then the newest published, each with its slide count, at most `limit`. One query. */
export const listAnnouncements = async (db: Kysely<DB>, limit: number): Promise<AnnouncementRow[]> => {
  const { rows } = await sql<{
    id: string;
    public_id: string;
    release_version: string;
    published_at: Date | null;
    slides: string;
  }>`
    SELECT a.id, a.public_id, a.release_version, a.published_at, count(s.id) AS slides
    FROM content.announcements a LEFT JOIN content.announcement_slides s ON s.announcement_id = a.id
    GROUP BY a.id ORDER BY (a.published_at IS NULL) DESC, a.published_at DESC NULLS LAST, a.id DESC LIMIT ${limit}`.execute(
    db,
  );
  return rows.map((row) => ({
    id: row.id,
    publicId: row.public_id,
    releaseVersion: row.release_version,
    publishedAt: row.published_at,
    slides: Number(row.slides),
  }));
};

/** Writes a draft with its slides in order, in one transaction and one insert. Operator or admin. Returns its id. */
export const createAnnouncement = (
  db: Kysely<DB>,
  actor: Actor,
  draft: Readonly<{ releaseVersion: string; slides: readonly Slide[] }>,
): Promise<string> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ id: string }>`
      INSERT INTO content.announcements (release_version) VALUES (${draft.releaseVersion}) RETURNING id`.execute(trx);
    const id = rows[0]?.id ?? '';
    await sql`
      INSERT INTO content.announcement_slides (announcement_id, seq, title, body, link_label, link_url)
      SELECT ${id}::uuid, t.seq - 1, t.title, t.body, t.link_label, t.link_url
      FROM unnest(${draft.slides.map((s) => s.title)}::text[], ${draft.slides.map((s) => s.body)}::text[],
        ${draft.slides.map((s) => s.link?.label ?? null)}::text[], ${draft.slides.map((s) => s.link?.url ?? null)}::text[])
        WITH ORDINALITY AS t(title, body, link_label, link_url, seq)`.execute(trx);
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'announcement_create',
      subject: id,
      details: { version: draft.releaseVersion, slides: draft.slides.length },
      ip: actor.ip,
    });
    return id;
  });

/**
 * Publishes a draft or withdraws a published one (back to a draft: nothing is deleted). Operator or admin. A draft
 * with no slide is not published; publishing a published one, or withdrawing a draft, is `state`.
 */
export const setAnnouncementPublished = (
  db: Kysely<DB>,
  actor: Actor,
  change: Readonly<{ id: string; published: boolean }>,
): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ published_at: Date | null; slides: string }>`
      SELECT a.published_at, (SELECT count(*) FROM content.announcement_slides s WHERE s.announcement_id = a.id) AS slides
      FROM content.announcements a WHERE a.id = ${change.id} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new AnnouncementError('not_found');
    if ((held.published_at !== null) === change.published || (change.published && Number(held.slides) === 0))
      throw new AnnouncementError('state');
    await sql`
      UPDATE content.announcements SET published_at = ${change.published ? sql`now()` : null} WHERE id = ${change.id}`.execute(
      trx,
    );
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: change.published ? 'announcement_publish' : 'announcement_withdraw',
      subject: change.id,
      ip: actor.ip,
    });
  });
