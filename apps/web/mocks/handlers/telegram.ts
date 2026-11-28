// `POST /v1/me/telegram/link-code`: a one-time code for linking a Telegram chat. A new code ends the one before it,
// as the API does; the mock never links a chat, since that is the bot's call on the internal listener.
import { telegramLinkCodeSchema } from '@invictus/contracts';
import { error, type MockResponse, type Scenario } from './pools.ts';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const VALID_SECONDS = 600;

export function createTelegram(scenario: Scenario) {
  let issued = 0;
  return {
    /** The next code, spelled from a counter so a replay of the mock gives the same codes. */
    createCode(now: number): MockResponse {
      if (scenario === 'error-500') return error(500, 'internal', 'The code could not be made.');
      if (scenario === 'error-429') return error(429, 'rate_limited', 'Too many requests.', 30);
      issued += 1;
      let rest = issued;
      let code = '';
      for (let i = 0; i < 8; i++) {
        code = ALPHABET[(rest * 7 + i * 5) % 32] + code;
        rest = Math.floor(rest / 3) + 1;
      }
      return { status: 201, body: telegramLinkCodeSchema.parse({ code, expiresAt: now + VALID_SECONDS }) };
    },
  };
}
