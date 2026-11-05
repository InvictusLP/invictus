# operations: plan for review, confirm and the signer role

Draft for approval, no code. It moves money and signs, so each PR below waits for approval before it is marked ready.

## Blockers

Sessions and principals in the api (#122) and the decode, validate and simulate package (#127) are not on main. Nothing
below starts before both, except the migration and the dependency rules, which stand alone.

## Pull requests

1. **Migration and boundaries.** Role `signer` with its own database login, its grants and RLS policies (it reads
   `execution.*` and what it needs to build a leg, writes only attempts and steps, never `users.*`); the api role
   cannot read the signer's secrets table. `execution.operations` gains `origin`, `group_id`, `mode`, `signer`,
   `review_version`, `expires_at`, `recover_of`; `users.identities` gains `last_used_at`. A dependency-cruiser rule: only
   `apps/worker/src/jobs/operation-advance` imports `@invictus/wallets/signer`, nothing under `apps/api` imports
   `bullmq`. Tests: grants against the catalog; the up, down, up run.
2. **Review.** `submitOperation`: plan, build, decode, simulate through `transactions`, store the review with its
   version and a 60 s expiry; `getOperation`, `listOperations`, `abandonOperation`. A stale version is 409.
3. **Confirm.** `confirmOperation` in one transaction: version check, step-up where the kind needs it, the act, the
   outbox row `operation.confirmed`. A retry with the same `Idempotency-Key` returns the first answer: one outbox row.
   For the user-signed path it checks each signed payload's signing hash equals the issued one and its signer is the
   wallet; `submitTransaction` and `replaceTransaction`.
4. **Signer role.** `operation-advance` registered only under `WORKER_ROLES=signer`: lease per (wallet, chain),
   caps checked in the lease's transaction (two concurrent confirms on one wallet run one after the other), a fresh
   build, the inner checks of the write-path design (every call registered, recipients the wallet, exact approvals,
   balance changes inside the bounds), sign, store bytes and hash before the first send, fan out the same bytes, hand to
   `operation-status`.
5. **Status.** `operation-status`: receipts and finality by each chain's own signal (a tag comparison), dropped by
   the rule of two providers plus a deadline; the next leg after a receipt.

## What it refuses

Signed bytes that differ from the issued payload; a review past its expiry or version; a call to an unregistered
target; a signer that lost its lease; a kind without its decoder.

## Needed before PR 4

- The legal answer that gates server-signed trading (until then the same pipeline runs with the user signing, and the
  signer role registers but signs nothing).
- Which of the Proposed write-path decisions (7702 batches, operation groups, just-in-time sequences) PR 4 may build
  against; the first cut handles one transaction per operation on one chain.
- The signer's secret store (Privy authorization key location, file mount name).
