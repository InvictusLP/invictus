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

## Rust service

Run `cargo test -p invictus-telegram --all-features` with Node 24 for the loopback fakes.
Build from the repository root with `docker build -f apps/telegram/rust/Dockerfile .`.
In addition to the TypeScript variables, set `WEB_PUBLIC_ORIGIN` to the HTTPS origin serving the web app
and the webhook. Local development origins show paths as text. Preview registration with
`invictus-telegram setup --dry-run`. Only an explicit `setup` registers anything.

## Rules here

- Reach only the configured internal API and the fixed Telegram Bot API. Never forward credentials or follow redirects.
- Compare the webhook secret in constant time before reading the body. Without a bot token, reply in the webhook
  response and leave deliveries pending. With a token, answer callbacks immediately. A tap edits the
  message it was made on; a typed command always gets a new message.
- A delivery Telegram refuses (403, or 400 in both its forms) is acknowledged: kept pending it would block the queue.
- Keep accounts private. Callback data names a screen only. Take the user from the authenticated update.
- Deliveries are pulled from the api and acknowledged one by one: at least once, deduplicated by id.
- `Idempotency-Key` is derived from the Telegram update id.
- Never hold or ask for a private key. Use native chat buttons only.
- One instance runs at a time.

## Lessons learned

- None yet.
