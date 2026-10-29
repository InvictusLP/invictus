// Token logos come only from INVICTUS's own CDN, by the content id the API answers (ADR-0123): the browser never loads
// a logo from an address a token chose. Without a CDN origin configured there is no logo, and the letter shows.
const ORIGIN = (process.env.NEXT_PUBLIC_LOGO_ORIGIN ?? '').trim().replace(/\/$/, '');
const ID = /^[0-9a-f]{64}$/;

/** The address of a logo on the CDN, or null when there is none, no CDN is configured, or the id is not one. */
export const logoSrc = (id: string | null | undefined, origin: string = ORIGIN): string | null =>
  id && ID.test(id) && origin.startsWith('https://') ? `${origin}/logos/${id}` : null;
