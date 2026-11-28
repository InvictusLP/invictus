import { type Kysely, sql } from 'kysely';
import type { DB } from '../../schema.ts';

export type OverviewCounts = Readonly<{
  openSuspensions: number;
  uncheckedHooks: number;
  activeInvitations: number;
  activeBans: number;
  activeBanners: number;
}>;

/** What waits on a maintainer, counted in one query: each count is a bounded read of its own index or small table. */
export const readOverviewCounts = async (db: Kysely<DB>, now: Date): Promise<OverviewCounts> => {
  const { rows } = await sql<Record<keyof OverviewCounts, string>>`
    SELECT
      (SELECT count(*) FROM compliance.suspensions WHERE decision IS NULL) AS "openSuspensions",
      (SELECT count(*) FROM dex.hooks WHERE review = 'unchecked') AS "uncheckedHooks",
      (SELECT count(*) FROM users.invitations
        WHERE used_by IS NULL AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})) AS "activeInvitations",
      (SELECT count(*) FROM users.access_rules WHERE effect = 'ban' AND revoked_at IS NULL) AS "activeBans",
      (SELECT count(*) FROM content.banners
        WHERE starts_at <= ${now} AND (ends_at IS NULL OR ends_at > ${now})) AS "activeBanners"`.execute(db);
  const row = rows[0];
  return {
    openSuspensions: Number(row?.openSuspensions ?? 0),
    uncheckedHooks: Number(row?.uncheckedHooks ?? 0),
    activeInvitations: Number(row?.activeInvitations ?? 0),
    activeBans: Number(row?.activeBans ?? 0),
    activeBanners: Number(row?.activeBanners ?? 0),
  };
};
