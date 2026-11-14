import Fastify, { type FastifyInstance } from 'fastify';
import { type LinkApi, replyTo } from './commands/link.ts';
import { secretMatches } from './webhook/secret.ts';
import { idempotencyKey, textMessageOf } from './webhook/update.ts';

export type ServerOptions = { readonly webhookSecret: string; readonly api: LinkApi };

const SECRET_HEADER = 'x-telegram-bot-api-secret-token';
const BODY_LIMIT = 64 * 1024;
const LIVEZ = '/livez';

/**
 * The webhook. The secret is checked in `onRequest`, before the body is read or parsed, so a caller without it costs
 * one hash and nothing else. A reply goes back in the response as a `sendMessage` call, which Telegram performs: the
 * app opens no connection to Telegram. Updates it does not read answer 200 with no body, so Telegram stops resending.
 */
export function buildServer({ webhookSecret, api }: ServerOptions): FastifyInstance {
  const app = Fastify({ bodyLimit: BODY_LIMIT, logger: false });
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === LIVEZ) return;
    if (!secretMatches(request.headers[SECRET_HEADER], webhookSecret)) return reply.code(401).send();
  });
  // The process runs. The app has no store, so there is no readiness beyond this; the container's check calls it.
  app.get(LIVEZ, async (_request, reply) => reply.code(200).send());
  app.post('/telegram/webhook', async (request, reply) => {
    const message = textMessageOf(request.body);
    if (!message) return reply.code(200).send();
    const text = await replyTo(message, idempotencyKey(message.updateId), api);
    return reply.code(200).send({ method: 'sendMessage', chat_id: message.chatId, text });
  });
  return app;
}
