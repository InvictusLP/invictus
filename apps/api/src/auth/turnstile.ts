import { GuardedFetchError, guardedFetch } from '@invictus/providers';
import { z } from 'zod';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const answer = z.object({ success: z.boolean() }).loose();

/** The challenge service could not be asked or did not answer: sign-in fails closed. */
export class TurnstileUnavailable extends Error {
  constructor() {
    super('turnstile unavailable');
    this.name = 'TurnstileUnavailable';
  }
}

/** Checks a form's challenge answer once; false is a failed challenge, a throw means it could not be checked. */
export const createTurnstile =
  (secret: string, fetcher: typeof guardedFetch = guardedFetch) =>
  async (token: string, ip: string): Promise<boolean> => {
    try {
      const result = await fetcher(SITEVERIFY, {
        method: 'POST',
        contentTypes: ['application/json'],
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: token, remoteip: ip }).toString(),
        maxBytes: 16_384,
        timeoutMs: 5000,
      });
      if (result.status !== 200) throw new TurnstileUnavailable();
      return answer.parse(JSON.parse(Buffer.from(result.body).toString('utf8'))).success;
    } catch (error) {
      if (error instanceof TurnstileUnavailable) throw error;
      if (error instanceof GuardedFetchError || error instanceof SyntaxError || error instanceof z.ZodError)
        throw new TurnstileUnavailable();
      throw error;
    }
  };
