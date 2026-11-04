import type { FastifyBaseLogger } from 'fastify';
import { type Ctx, handler, type Output } from '../../http/bind.ts';

type Answer = Output<'listAnnouncements'>;

const SLIDES = `
SELECT a.release_version, s.id::text AS id, s.title, s.body, s.media_kind, s.media_url, s.poster_url, s.alt,
       s.link_label, s.link_url
FROM content.announcements a
LEFT JOIN content.announcement_slides s ON s.announcement_id = a.id
WHERE a.id = (SELECT id FROM content.announcements WHERE published_at <= now() ORDER BY published_at DESC LIMIT 1)
ORDER BY s.seq
LIMIT 12`;

const BANNERS = `
SELECT public_id AS id, level, message, link_label, link_url
FROM content.banners
WHERE starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
ORDER BY starts_at DESC, public_id
LIMIT 3`;

type SlideRow = {
  release_version: string;
  id: string | null;
  title: string | null;
  body: string | null;
  media_kind: 'image' | 'video' | null;
  media_url: string | null;
  poster_url: string | null;
  alt: string | null;
  link_label: string | null;
  link_url: string | null;
};
type BannerRow = {
  id: string;
  level: 'info' | 'warning' | 'critical';
  message: string;
  link_label: string | null;
  link_url: string | null;
};

const link = (label: string | null, url: string | null) => (label !== null && url !== null ? { label, url } : null);
const within = (text: string | null, max: number): boolean => text !== null && text.length <= max;

/**
 * The current announcement's slides and the banners that apply now. The console allows longer text than the contract
 * serves; a row over the contract's bounds is left out and named in the log, never cut.
 */
export function announcements(
  slides: readonly SlideRow[],
  banners: readonly BannerRow[],
  now: number,
  log: Pick<FastifyBaseLogger, 'warn'>,
): Answer {
  const skipped: string[] = [];
  const updates = slides.flatMap((row) => {
    if (row.id === null) return [];
    const media =
      row.media_kind === 'image' && row.media_url !== null
        ? ({ kind: 'image', url: row.media_url, alt: row.alt ?? '' } as const)
        : row.media_kind === 'video' && row.media_url !== null && row.poster_url !== null
          ? ({ kind: 'video', url: row.media_url, poster: row.poster_url, alt: row.alt ?? '' } as const)
          : null;
    if (!(within(row.title, 80) && within(row.body, 600) && (row.alt ?? '').length <= 160)) {
      skipped.push(`slide:${row.id}`);
      return [];
    }
    return [
      {
        id: row.id,
        title: row.title as string,
        body: row.body as string,
        media,
        link: link(row.link_label, row.link_url),
      },
    ];
  });
  const bars = banners.flatMap((row) => {
    if (row.message.length > 200) {
      skipped.push(`banner:${row.id}`);
      return [];
    }
    return [{ id: row.id, level: row.level, message: row.message, link: link(row.link_label, row.link_url) }];
  });
  if (skipped.length > 0) log.warn({ skipped }, 'content over the contract bounds left out');
  return { version: slides[0]?.release_version ?? '0', updates, banners: bars, asOf: now };
}

const MAX_AGE_SECONDS = 300;

/** Release notes and banners that apply now, from `content.*`. */
export const listAnnouncements = handler(
  'listAnnouncements',
  async ({ services, log, clock }: Ctx) => {
    const [slides, banners] = await Promise.all([
      services.pool.query<SlideRow>(SLIDES),
      services.pool.query<BannerRow>(BANNERS),
    ]);
    return announcements(slides.rows, banners.rows, Math.floor(clock.now() / 1000), log);
  },
  {
    maxAgeSeconds: MAX_AGE_SECONDS,
    staleWhileRevalidateSeconds: 3600,
    version: ({ clock }) => String(Math.floor(clock.now() / (MAX_AGE_SECONDS * 1000))),
  },
);
