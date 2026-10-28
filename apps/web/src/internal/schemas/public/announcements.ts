// Schema construction is pure: unused contracts can be removed from browser bundles.
// `GET /v1/announcements`: what the team tells every user, the same for everyone. DRAFT for the web prototype
// (2026-10-24): the "What's new" slides of a release, and the bars over the top of the terminal that warn of an
// update of the servers or anything else. The API sends only what is current: a bar is in the answer while it applies,
// and the web decides nothing about when it starts or ends.
import { z } from 'zod';
import { unixSeconds } from './pools.ts';

/** How loud a bar is: news, a warning (an update to come), or something that affects funds right now. */
export const ANNOUNCEMENT_LEVELS = ['info', 'warning', 'critical'] as const;
export type AnnouncementLevel = (typeof ANNOUNCEMENT_LEVELS)[number];

/** An address the web may load or open: https, or a path on the web's own origin. Never `javascript:` or `data:`. */
const address = /* @__PURE__ */ z
  .string()
  .max(500)
  .regex(/^(https:\/\/|\/(?!\/))/);

const linkSchema = /* @__PURE__ */ z.object({ label: z.string().min(1).max(40), url: address });

const updateSchema = /* @__PURE__ */ z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(80),
  body: z.string().min(1).max(600),
  /**
   * What is over the slide, about 16:9: a picture (PNG, WebP) or a video (MP4, H.264, no sound), which plays muted
   * and loops (owner, 2026-10-24: a video instead of a GIF, a third of the size). A video's `poster` is its first
   * frame, shown while it loads and in its place when the user asked for less motion.
   */
  media: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('image'), url: address, alt: z.string().max(160) }),
      z.object({ kind: z.literal('video'), url: address, poster: address, alt: z.string().max(160) }),
    ])
    .nullable(),
  link: linkSchema.nullable(),
});

const bannerSchema = /* @__PURE__ */ z.object({
  /** A new id is a new bar: one a user closed stays closed only while its id is the same. */
  id: z.string().min(1).max(64),
  level: z.enum(ANNOUNCEMENT_LEVELS),
  message: z.string().min(1).max(200),
  link: linkSchema.nullable(),
});

export const announcementsSchema = /* @__PURE__ */ z.object({
  /** The release the updates are of. A user sees them once per version, on their own; after that from the menu. */
  version: z.string().min(1).max(64),
  updates: z.array(updateSchema).max(12),
  banners: z.array(bannerSchema).max(3),
  asOf: unixSeconds,
});
export type Announcements = z.infer<typeof announcementsSchema>;
export type AnnouncementUpdate = Announcements['updates'][number];
export type AnnouncementBanner = Announcements['banners'][number];
