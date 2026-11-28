/** What came of sending one message. A `retry` stays pending; a `dropped` one can never be sent and is acknowledged. */
export type SendOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'dropped' }
  | { readonly kind: 'retry'; readonly afterMs: number };

export type Sender = (chatId: string, text: string) => Promise<SendOutcome>;

const ORIGIN = 'https://api.telegram.org';
const DEFAULT_RETRY_MS = 30_000;

/**
 * `sendMessage` of the Bot API, which this file alone calls. The origin is a constant, never taken from a message, and
 * redirects are refused. The token is in the URL Telegram requires, so it is never logged and no error carries it: a
 * failure is only an outcome. A chat that blocked the bot or is gone (403, 400) can never receive it, so it is dropped;
 * 429 and every other failure keeps the message pending, and 429 names how long to wait.
 */
export function telegramSender(options: {
  readonly token: string;
  readonly timeoutMs: number;
  readonly send?: typeof fetch;
}): Sender {
  const { token, timeoutMs, send = fetch } = options;
  return async (chatId, text) => {
    try {
      const response = await send(`${ORIGIN}/bot${token}/sendMessage`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      });
      if (response.ok) {
        await response.body?.cancel();
        return { kind: 'sent' };
      }
      const parameters = response.status === 429 ? await response.json().catch(() => null) : null;
      if (response.status !== 429) await response.body?.cancel();
      if (response.status === 403 || response.status === 400) return { kind: 'dropped' };
      const seconds = (parameters as { parameters?: { retry_after?: unknown } } | null)?.parameters?.retry_after;
      const afterMs = typeof seconds === 'number' && seconds > 0 ? Math.min(seconds * 1000, 300_000) : DEFAULT_RETRY_MS;
      return { kind: 'retry', afterMs };
    } catch {
      return { kind: 'retry', afterMs: DEFAULT_RETRY_MS };
    }
  };
}
