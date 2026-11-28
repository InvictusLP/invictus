import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';
import { recordMaintainerAudit } from './passkeys.ts';
import { requireRole } from './sessions.ts';

type Actor = Readonly<{ actorId: string; ip: string }>;
export type BannerLevel = 'info' | 'warning' | 'critical';

export class BannerError extends Error {
  readonly code: 'not_found' | 'ended';
  constructor(code: BannerError['code']) {
    super(code);
    this.name = 'BannerError';
    this.code = code;
  }
}

export type BannerRow = Readonly<{
  id: string;
  level: BannerLevel;
  message: string;
  link: Readonly<{ label: string; url: string }> | null;
  startsAt: Date;
  endsAt: Date | null;
}>;

/** Banners not yet ended (shown now or scheduled), newest start first, at most `limit`. */
export const listBanners = async (db: Kysely<DB>, now: Date, limit: number): Promise<BannerRow[]> => {
  const { rows } = await sql<{
    public_id: string;
    level: BannerLevel;
    message: string;
    link_label: string | null;
    link_url: string | null;
    starts_at: Date;
    ends_at: Date | null;
  }>`
    SELECT public_id, level, message, link_label, link_url, starts_at, ends_at FROM content.banners
    WHERE ends_at IS NULL OR ends_at > ${now} ORDER BY starts_at DESC, public_id LIMIT ${limit}`.execute(db);
  return rows.map((row) => ({
    id: row.public_id,
    level: row.level,
    message: row.message,
    link: row.link_label !== null && row.link_url !== null ? { label: row.link_label, url: row.link_url } : null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
  }));
};

/** Schedules a banner. A critical one (a maintenance notice) is for an admin; info and warning for an operator. */
export const createBanner = (db: Kysely<DB>, actor: Actor, banner: Omit<BannerRow, 'id'>): Promise<string> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, banner.level === 'critical' ? 'admin' : 'operator');
    const { rows } = await sql<{ public_id: string }>`
      INSERT INTO content.banners (level, message, link_label, link_url, starts_at, ends_at)
      VALUES (${banner.level}, ${banner.message}, ${banner.link?.label ?? null}, ${banner.link?.url ?? null},
        ${banner.startsAt}, ${banner.endsAt})
      RETURNING public_id`.execute(trx);
    const id = rows[0]?.public_id ?? '';
    await recordMaintainerAudit(trx, {
      maintainerId: actor.actorId,
      action: 'banner_create',
      subject: id,
      details: { level: banner.level, startsAt: banner.startsAt.toISOString() },
      ip: actor.ip,
    });
    return id;
  });

/** Ends a banner at `now` (a scheduled one that has not begun is ended at its start). Operator or admin; nothing is deleted. */
export const endBanner = (db: Kysely<DB>, actor: Actor, id: string, now: Date): Promise<void> =>
  db.transaction().execute(async (trx) => {
    await requireRole(trx, actor.actorId, 'operator');
    const { rows } = await sql<{ ends_at: Date | null }>`
      SELECT ends_at FROM content.banners WHERE public_id = ${id} FOR UPDATE`.execute(trx);
    const held = rows[0];
    if (!held) throw new BannerError('not_found');
    if (held.ends_at !== null && held.ends_at <= now) throw new BannerError('ended');
    await sql`UPDATE content.banners SET ends_at = GREATEST(${now}, starts_at + interval '1 second') WHERE public_id = ${id}`.execute(
      trx,
    );
    await recordMaintainerAudit(trx, { maintainerId: actor.actorId, action: 'banner_end', subject: id, ip: actor.ip });
  });
