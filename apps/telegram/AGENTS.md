# telegram

`@invictus/telegram`: the Telegram bot. A client of the api with no keys and no business logic: commands, webhook
intake and delivery of alerts and digests.

Built so far: the webhook intake (`src/server.ts`), the `/start <code>` link command (`src/commands/`), the api client
(`src/api/client.ts`) and the entrypoint. The client is the one file that reaches the network; `check:fetch` allows it
because its origin is the operator's own internal listener. The image (`Dockerfile`) and the `telegram` Compose
service, which sits in its own profile (`pnpm stack --profile telegram up -d`), not in `apps`; `/livez` is its health
check. In production its digest defaults to one no registry holds, so the bot starts only once the deployment sets
`INVICTUS_TELEGRAM_DIGEST`, and the edge route to `/telegram/webhook` is the deployment's own. The delivery loop
(`src/delivery/`) pulls pending messages, sends each with `sendMessage` (`telegram.ts`, the one file that calls the
Bot API, at its fixed origin) and acknowledges it; it runs only with `TELEGRAM_BOT_TOKEN`, so without the token every
message stays pending. At least once across a crash between send and acknowledgement. Quiet hours and the digest are
decided where the delivery is stored, not here. Commands for a linked account: `/status` (unread alerts and active
rules, from `GET /v1/telegram/status`, which resolves the asking Telegram user to their own account and returns only
that account's counts) and `/help`; an unlinked chat gets only the link instruction. Not yet: commands beyond these.

## Commands

```sh
pnpm --filter @invictus/telegram check-types
pnpm --filter @invictus/telegram test
```

## Rules here

- It reaches only the api's internal listener, with its service credential plus the user's linked Telegram identity;
  it imports `contracts`, `core`, `config` and `observability` only. No database, no queue.
- The webhook secret header is compared in constant time before the body is parsed. Replies go back in the webhook
  response as a `sendMessage` call, so the app opens no connection to Telegram.
- Deliveries are pulled from the api and acknowledged one by one: at least once, deduplicated by id.
- `Idempotency-Key` is derived from the Telegram update id.
- A send or withdrawal is answered with a link to its review on the web; the bot never moves funds.
- One instance runs at a time.

## Lessons learned

- None yet.
