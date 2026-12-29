# Telegram service

The bot uses the private API listener. It has no database connection. Typed commands send a fresh card.
A button edits the message that carried it. The authenticated Telegram sender identifies the user.
Callback data selects a page or a resource, and a rule change includes the revision shown to the user.

The internal API host must supply the service bearer and a Telegram key provider. With no keys it refuses
service operations with 503. The synthetic key provider lives only in the parity example.
Register commands and the webhook explicitly with `invictus-telegram setup`. Preview with `setup --dry-run`.

## Local checks

Run from the repository root with the workspace dependencies installed. The last check uses Docker for
throwaway PostgreSQL and Redis instances. The Bot API fake listens only on loopback.

```sh
cargo test --locked -p invictus-telegram --all-features
node apps/telegram/rust/tests/linked.mjs
```

The linked test builds the Rust API parity example and the bot test binary. It starts at a fired
notification and its pending delivery, checks the alert buttons and acknowledgement, presses
**Mute this rule** and **8 h**, then verifies the new revision and mute time in PostgreSQL.
Only a test build accepts the loopback Bot API port.

Positions show one holding per page. Result uses the seven-day portfolio summary. Quiet hours
and digest settings belong to each rule. Unreachable chats keep their link but lose the encrypted
delivery address. To receive alerts after blocking the bot, unblock it, unlink in Settings and link again.
