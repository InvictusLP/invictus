# api

`@invictus/api`: serves every contract operation over HTTP and one live WebSocket per browser tab, resolves callers and
sessions, records the user's own writes, and plans and simulates operations for review. It reads and it opens doors; it
does not compute market data or move money.

Entry: `src/main.ts` starts both listeners, loaded with `node --import ./src/telemetry.ts` so the instrumentation patches
every later import. `src/routes.ts` holds the route table: operations with a handler in `built`, the rest in
`NOT_IMPLEMENTED` (answered 501). An operation in neither is a type error; building one moves its id out of the list.

## Commands

```sh
pnpm --filter @invictus/api check-types
pnpm --filter @invictus/api start
pnpm --filter @invictus/api test
pnpm --filter @invictus/api test:parity    # builds the Rust router and compares both APIs; Docker and Cargo must run
```

## The Rust router

`rust/src/public_v1` serves the operations that are ported; `unserved.rs` lists the rest, each answered 501. The
TypeScript API is its specification: `tests/parity` runs both on one seeded database and compares status, headers and
body. Porting an operation moves its id from `unserved.rs` to `tests/parity/coverage.ts` with cases for each branch.
The two deliberate differences of the shared layer are named in `tests/parity/servers.ts`. Two more fail closed
where TypeScript breaks: `quoteSwap` refuses a slippage outside 0 to 100 percent (its minimum would pass the output or
fall below zero), and `estimatePoolRange` answers `unavailable` for a range too narrow at its price to hold any worth.

Every read runs with `row_security = off`, so a policy that would hide rows is an error, never a shorter answer; only a
statement built with `Statement::policed` may read a table with policies. Not there yet: `getPool` and `searchPools` do
not ask for a stale pool's figures again (that needs a Redis client).

An operation of a signed-in account goes through `account::answer`: the caller first, then the input, then a read by
`Store::read_as`, which turns row security on and sets `app.principal_id` for its transaction. Whose session a cookie
is comes from `users.sessions` on every request (`session.rs`), one statement by its unique index; at most once a minute
that also moves the idle limit and asks whether the account may still hold a session. TypeScript asks a copy in Redis,
which a session ended by Rust would not reach, so the two never serve accounts side by side. Without `Accounts` every
such operation answers 501.

`runtime.rs` is the deployed binary, behind the edge proxy: on the loopback unless `INVICTUS_PUBLIC_HOST` says
otherwise, with `/livez` and `/readyz` on a private listener (`HEALTH_HOST`, `HEALTH_PORT`), which `invictus-api check`
asks in the image. A stop ends once every answer begun is sent, within `api.runtime.drainTimeoutMs`. What is public is
read as `readonly`, over connections whose CA is pinned (`INVICTUS_PUBLIC_DB_*`). `INVICTUS_PUBLIC_WRITER_USER` and
`INVICTUS_PUBLIC_WRITER_PASSWORD_FILE` name the login that reads and writes accounts, `api` or a member of it alone;
with it `API_TRUST_PROXY` must name the proxy, or the audit log would hold the proxy's address. Its certificate is
checked by name and CA, but `sqlx` also trusts the public roots, which an image needs for calls to the vendor.
`PRIVY_APP_ID` with `PRIVY_JWKS_URL`, `PRIVY_APP_SECRET_FILE` and `TURNSTILE_SECRET_FILE` are each optional, and what
needs an absent one answers 503. `runtime.test.ts` starts the binary as a deployment does.

A write goes through `write::answer`: the caller is checked before the input, the input before the `Idempotency-Key`.
Its body is held to a `Shape` (`body.rs`), which gives the codes and messages of the contract's zod schemas. The key's
claim, the change, its audit record and the kept answer are **one transaction**, so a crash leaves all of them or none
and a copy that arrives meanwhile waits and is given the first answer; TypeScript uses three and answers that copy 409.
An audited write needs the client's address (`Client`, a request extension the listener sets) and is refused without
it. `tests/parity/writes.test.ts` sends each write to both APIs on two copies of one database and compares the answers
and every row of the account's tables; a ported write's id goes to `PORTED_WRITES` with its steps.

A write that must hear from the wallet vendor (`createWallet`, `syncIdentities`) goes through `write::answer_after`: no
transaction is open while the vendor is asked, and a kept answer is given without asking. The vendor is behind the
traits of `vendor.rs`, each optional; without one its operations answer 503. `privy.rs` is Privy, for tokens and
logins, and `turnstile.rs` the challenge of the sign-in form. A step-up can be started and its proof spent; answering
one (`finishStepUp`) waits for a library that recovers an EVM signer without an open advisory.

A sign-in (`sign_in.rs`) asks for the challenge and then the token with no transaction open, and then makes the account
and its session, or refuses, in one. A refusal rolls all of it back, leaves the session the request came with, and is
recorded on its own. No `Idempotency-Key` is held for it, since a repeat could not be given the cookie.

A stored JSON document (a review, an alert rule, preferences) is read into types built from `document.rs`, never passed
through: a field the contract does not name is left out, and a document that breaks the contract is refused whole.

`settings.rs` reads the `system.settings` rows this router uses at the start and every 30 seconds, with the bounds and
defaults of `src/settings.ts`: a new key or bound changes in both. A router does not start until it has read them once.

## Rules here

- One handler per `operationId`, bound through a typed, exhaustive map of the registry; auth, callers and idempotency
  come from the registry entry, never from the handler.
- A write is refused before its handler runs when it is cross-site (`Origin` is not the web origin), not JSON, over
  `api.runtime.maxBodyBytes`, or carries a key its schema does not name at any depth (`http/unknown-keys.ts`); every
  write but a DELETE needs an `Idempotency-Key`. A problem carries no stack and no parser detail.
- The public listener answers the web from its own origin (`api.lpinvictus.com`, apart from the web's): `@fastify/cors`
  allows exactly `WEB_ORIGIN`, with credentials, the contract's methods and headers and a preflight cache of
  `api.cors.maxAgeSeconds`; any other origin gets no CORS header. `@fastify/helmet` sets the security headers on both
  listeners (HSTS on the public one only; no CSP on JSON). The session cookie stays host-only (`__Host-`).
- `GET /docs` (Swagger UI, `@fastify/swagger-ui`) and `GET /openapi.json` serve the checked-in
  `packages/schemas/openapi.json` on the public listener, assets from this process, in a scope of their own whose CSP
  (`http/docs.ts`) names no outside origin; `API_PUBLIC_ORIGIN`, when set, is the document's only `servers` entry. They
  read no database or Redis (the rate limit apart).
- `POST /csp-report` (public listener, outside `/v1`) takes the browser's violation reports in either format, bounded
  by `api.csp`: it counts them by directive and logs a `security.csp_violation` event with the blocked origin and page
  path only. Security events are logged only through `logSecurityEvent`, whose fields cannot hold a secret.
- Two listeners from one route table: the public one behind the edge proxy, and an internal one on the private
  network for service callers (the Telegram app). A service credential is accepted only on the internal listener.
- A step-up is a 60-second challenge bound to one action, answered with an embedded wallet's signature, and spent once
  inside the transaction of the action it allows (`requireStepUp`). Registering a wallet asks the wallet vendor's
  directory whether the wallet is the session's user's; with no directory configured it answers 503 (fail closed).
- `API_TRUST_PROXY` is the edge proxy's exact address (comma separated addresses, never a range, name, `true` or `*`; the
  api refuses to start otherwise) and production requires it; the proxy replaces any incoming `X-Forwarded-For` with the
  client's address. Unset, or a proxy that forwards the caller's own header, gives every anonymous caller one rate-limit
  bucket or lets a caller pick its bucket.
- Callers are `anon`, `session`, `service` or `key`. Row-level security is forced; another principal's id answers 404.
- Work for other processes is asked only through an outbox row written in the same transaction as its cause, or a
  bounded Redis mark. A GET writes no outbox row. The queue client is never imported (enforced by boundaries).
- Session, rate limit and touch resolve in one Redis call; Postgres answers a miss.
- A private query runs only through `call.db(principal, ...)`, a transaction that sets `app.principal_id` for its own
  life. Procedures under `account/` and `wallets/` import neither `pg` nor the services (enforced by boundaries).
- An account that is not active, is under an unlifted suspension or holds a sanctioned wallet loses every session at its
  next touch (at most once a minute per session), through the same tombstone and revoke as any ended session.
- Ending a session records `revoked_at`, tombstones its cache key for the gate and publishes its hash, so sockets close.
- The api writes no `market`, `asset` or `network` table (bar its own RPC usage counts), calls no third party per
  request (the one exception is `syncIdentities`, below), never signs or broadcasts, and never imports the signing
  entry of `wallets`.
- A live socket is bounded by `api.live`: sockets per caller, frame size and rate, send buffer, life and ping. A frame
  over a bound is never read, and a peer that cannot keep up is closed, never buffered.
- `getToken` answers only from the stored tables: a token's security is what the checkers stored (a check no checker
  answered is left out, never passed; two answers to one check keep the worse), and what third parties declare about it
  is null until it is stored with its source and time.
- `getPool` answers from the stored tables: an action is offered only when `execution.action_flags` turns it on for the
  pool's deployment, a price comes from the stored state of a tick or reserve pool and is otherwise `unavailable`, and
  viewing a pool asks for its figures again only through the bounded Redis mark (no outbox row).
- `quoteZap` uses the state of Uniswap v2 or a v3-style tick pool to split one token between a swap and a mint.
  It checks freshness before sharing the simulation by pool, block, revisions and input. Fee details without a
  schedule or an execution plan remain unavailable. Only the Rust router serves this read.
- `quoteSwap` computes in process from the stored state: a tick pool crosses its stored ticks, a constant-product pool
  (Uniswap v2, Aerodrome, Ramses v2) applies the pair's `getAmountOut` to its stored reserves and fee, and a Raydium
  constant-product pool uses the program's `swap_base_input` over the stored reserves with the fee rates the indexer
  kept in the state row, a Raydium concentrated pool its `swap` over the stored price, liquidity and whole set of
  initialised ticks, and a Meteora DAMM v2 pool its `get_swap_result_from_exact_input` over the stored price,
  liquidity and range. Any other Solana pool (a DLMM pool has its own rounding, fee and range), any
  other grid, a missing reserve, fee, decimals or symbol answers 503 and an amount too small to pay out answers 400.
- `getPoolDepth` bins a tick pool's stored distribution; a constant-product pool is shown as one position over the whole
  range holding `⌊√(r0·r1)⌋` at its exact `r1 / r0`, and a Meteora DLMM pool as its stored bins around the active one at
  the program's own bin price (token X is token0). Any other pool, missing reserves or state, or a price outside the
  range answers 503.
- `estimatePoolRange` replays the pool's stored swaps (`market.swaps`) over the lookback with `replayRange` from `data`:
  a notional deposit of one whole token1 at the window's start price, each swap inside the range earning its fee share
  of the liquidity stored beside it. A window past `api.market.swapDays`, with no swap before it, over the bound of
  swaps one read holds, or with a swap lacking its stored tick or liquidity, is `unavailable` with the reason, never
  interpolated; a pool with no tick grid answers 503 and a range its prices cannot hold 400.
- Sensitive actions (sign-in allowed and refused, session revoke, wallet remove, identity link and unlink, a new
  consent) append to `audit.log` through `recordAudit` (`audit.append`, the only write path: it chains each row to the
  one before and records the address in `audit.ips`), on the client of the transaction the action runs in; a record
  holds ids, codes and counts only, never a secret. A refused sign-in is recorded after its transaction rolls back.
- `syncIdentities` is the one operation that calls a third party per request, by the user's own act of linking or
  unlinking a login: it re-reads the account's logins from the wallet vendor's REST API (`auth/identity-directory.ts`,
  the app secret in `PRIVY_APP_SECRET`, the guarded fetch, one call, bounded size and time). The token must be the
  session's own user's; a Google or external-wallet login the vendor lists is linked, one it dropped is unlinked, each
  with an audit record. Telegram links are the bot's and are never touched. Without the secret the operation is 503.
- Alert rules (`procedures/alerts/`): each kind names what it is about and the condition fields it needs, exactly
  (`kinds.ts`); a rule of another subject or condition is 400. An account keeps at most `api.alerts.maxRules` live rules
  (the account row is locked while counting). A change carries the revision it was made on; another is 409. A delete
  marks the rule (`deleted_at`) and switches it off, since its notifications keep a foreign key to it.
- The inbox (`procedures/alerts/inbox.ts`) serves a notification's link only when it is a path of the web's own origin
  (`/…`, not `//…`, no scheme); any other link, or none, becomes `/alerts`. Marking read is idempotent and answers the
  unread count.
- Portfolio reads (`procedures/portfolio/`, `reads/portfolio.ts`) are of the stored rollups (`portfolio.days`,
  `totals`, closed `holdings`) under the account's row-level security, never recomputed per request. A day or holding
  with an amount the ledger could not value is `unavailable` with that reason, never 0; a figure's time is the rollup's
  `as_of` (or the holding's close). A position is named `chain:protocol:variant:deployment:poolKey:ref`, the ref being
  an EVM position token's number in decimal or a Solana account in base58.
  Performance and history read the closed holdings of a period (7, 14 or 30 UTC days, 30 without one) grouped by
  position, pool, pair or token (a position counts under each of its two tokens); a sum is given only when every
  holding of the group has the figure, and best and worst day are compared exactly in SQL, never as floats.
  A closed position's replay is the one the worker stored at its close (`portfolio.replays`, its candles as
  `{ "candles": [...] }`): the api adds nothing to it, places the exactly valued adds and claims of the ledger on the
  candle that holds them, and answers 404 for a position with no stored replay.
- Rewards lists (`procedures/rewards/lists.ts`) are of the account's own stored claims and referral rows under
  row-level security, 50 to a page. A referred user is shown by a masked id (a hash prefix), never the account id, and
  without a handle, since the referred user's profile is not readable by the referrer.
- Operation reads (`procedures/operations/read.ts`) answer from the stored rows under row-level security, the steps and
  subjects of a page in two statements. Only what is stored is said: `confirmations` and `detail` are null, `awaiting`
  is the first step still waiting while the operation is `submitted` or `pending`, `txHash` and `includedAt` come from
  the latest attempt of the last step that has one, `submittedAt` is the first send. A pool subject also matches the
  account's positions in it. An operation of kind `limit-order` is a fault until its order is stored in a form that read
  can state.
- `abandonOperation` locks the operation row, turns a `review` into `abandoned` and releases its reservations in one
  transaction; an `abandoned` or `expired` one answers the same with no change; any later status is 409
  `operation_signed`.
- Open positions (`procedures/portfolio/positions.ts`) are read from the worker's stored valuation
  (`portfolio.valuations`), the largest deposit first, up to 100; a holding not valued yet is not listed. A value is
  present only when every held token had a price, the range ends are USD per base token from the ticks and the quote's
  price, `state` is `near-edge` within `api.portfolio.nearEdgePercent` of the range width from an end, and
  `changePercent` is the value against the deposit. Unclaimed fees, APR and liquidity bars are `unavailable` with their
  reason until stored, never 0.
- `listPositions` is a page: `limit` (the setting `api.portfolio.positionsPage.default` without one, a 400 past
  `positionsPage.max`) and a `cursor` that names the last holding of the page; the next page is the open holdings after
  it in the order of deposit (largest first, unvalued last) and id, and a cursor that is not one of the account's open
  holdings is 400.
- The document says what the server does: `CACHED_READS` (schemas) are the public reads with `ETag`, a public
  `Cache-Control` and a `304`; every other answer and every problem is `Cache-Control: no-store`; a 429 carries
  `Retry-After` and a 503 does when it knows when. No `RateLimit` header is sent, so none is documented.
  `tests/integration/headers.test.ts` holds the list to the handlers that declare a cache policy and each header to a
  real request.
- The portfolio summary (`procedures/portfolio/summary.ts`) adds the open valuations by chain, protocol and range
  state in SQL; a total is present only while no position in it is unvalued. Realized results are the daily rollup's
  over the period. Wallet balances, unclaimed fees, any change over time, token allocation and per-pool results are
  `unavailable` (or empty) until stored, never 0.
- A referral code (`procedures/rewards/code.ts`) is claimed first come, first served under the same cooldown and kept
  names as a username: 409 `reserved`, `taken` or `change_cooldown`, and the held code claimed again (in any letter
  case) answers unchanged. Its link is the web's own origin and `/@code`.
- An idempotent write of a signed-in account runs once per `Idempotency-Key` (8 to 128 visible characters, the table's
  bound): the key is claimed in `system.idempotency_keys` before the handler runs, with the route and the hash of the
  canonical body; a live key with the same route and body answers the stored answer (`Idempotent-Replayed: true`), a live
  key with another route or body is 422 `idempotency_key_reused` and runs nothing, a claim whose first write is still
  running is 409 `idempotency_in_progress`, and a write that fails lets its key go. A claim not completed is taken over
  after `api.idempotency.inFlightSeconds`; an answer is kept for `retainSeconds` and purged by the worker. A caller
  without a session has no row to hold a key under, so only the header's shape is checked.
- The leaderboard (`procedures/rewards/leaderboard.ts`) is the latest stored snapshot read through `reward.leaderboard`,
  which holds no account id, by pseudonymous id, 50 to a page. The account's own place is found by its own pseudonym;
  an account outside the ranking is `listed: false` with no rank. With no snapshot stored the answer is 503, never an
  empty page with a made-up time.
- A review is bound by its hash, expires, and a step-up is single-use.

## Lessons learned

- None yet.
