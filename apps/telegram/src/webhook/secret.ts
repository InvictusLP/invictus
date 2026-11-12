import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Whether the header equals the secret, in constant time. Both sides are hashed first so the comparison always sees
 * 32 bytes, whatever the header's length; an absent or repeated header never matches.
 */
export function secretMatches(header: string | readonly string[] | undefined, secret: string): boolean {
  if (typeof header !== 'string') return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header), digest(secret));
}
