import { createHmac } from 'node:crypto';

/**
 * The `user` field of a log line: HMAC-SHA-256 of the principal under a key the deployment rotates. Lines within one
 * key's period join; the raw id never appears, and without the key the value cannot be reversed or recomputed.
 */
export function pseudonym(principal: string, key: string): string {
  if (key === '') throw new Error('pseudonym key is empty');
  return createHmac('sha256', key).update(principal).digest('hex');
}
