# chains

`@invictus/chains`: the RPC transport for every chain: endpoints and tiers, circuit breakers, routing and failover,
head feeds, Multicall planning, broadcast and metering.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/chains check-types
pnpm --filter @invictus/chains test
```

## Rules here

- One transport plans, routes, breaks circuits and coalesces reads; only the most urgent calls are hedged.
- Routing takes the configured priority list, uses the first healthy endpoint, fails over, and fails back after 60 s.
  A breaker is kept per provider, chain and method class; a fatal answer disables an endpoint for 15 minutes.
- Multicall plans respect each chain's size and gas caps, with `allowFailure`.
- A broadcast sends the same bytes to every path, private where the chain has one.
- An error never carries an endpoint URL or key; endpoints are named by id. Nothing here reads `process.env`.

## Lessons learned

- None yet.
