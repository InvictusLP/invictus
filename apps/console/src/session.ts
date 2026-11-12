import { createHash } from 'node:crypto';

export const SESSION_COOKIE = '__Host-console_session';

export const sha256 = (text: string) => createHash('sha256').update(text).digest();
