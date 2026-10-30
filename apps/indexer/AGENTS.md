# indexer

`@invictus/indexer`: follows each chain's head, decodes the events of verified pools, and writes what events carry:
swaps, positions, candles, windows, pool state and warm Redis keys. It reads chains only through `@invictus/chains`,
calls no other third party and serves no client.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/indexer check-types
pnpm --filter @invictus/indexer test
```

## Rules here

- Handlers are synchronous and deterministic and never read the chain: the engine loads each touched pool once per
  batch and the handlers change it in memory.
- A pool counts only once its factory verifies it.
- A chain is owned through a lease row renewed every 5 s for 15 s; the checkpoint compare-and-set is the second fence.
  Two runners on one chain never both write.
- Postgres first, in one transaction with the cursor, the events and the outbox; Redis after the commit.
- Each runner has its own abort signal; repeated crashes halt that chain with an alert, not the process.
- Provisional (pre-confirmation) values go to Redis only, never to Postgres.
- It never reads pool state on a timer, fetches token metadata, tracks attention or signs.
- One folder per chain under `chains/` and per protocol under `protocols/`; adding one touches only its folder and its
  registration.

## Lessons learned

- None yet.
