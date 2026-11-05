# transactions: plan for the decode, validate and simulate package

Draft for approval, no code. It moves money, so each PR below waits for approval before it is marked ready.

## What the package does

Given an operation's built calls, it answers three questions before a user confirms: what do these bytes do (decode),
are they allowed (validate), and what do they change (simulate). Any doubt refuses. It signs nothing and holds no key.

## Shape

- `intent.ts`: the decoded form of a call tree: `{ chain, calls: [{ to, selector, kind, args, recipient }] }`, amounts
  as `bigint`.
- `registry/`: for each registered contract (by chain and address, from `protocols`' reviewed deployments) the
  selectors it may be called with per operation kind, and how to decode each. An address not listed, or a selector not
  listed for it, is `unknown-target`: refused.
- `decode.ts`: recursive: a wrapper call (`multicall`, `execute`, an action list) decodes into its inner calls until
  every leaf is a registered call; a payload that does not decode to the end is refused.
- `validate.ts`: every recipient is the signing wallet; approvals are exact and to registered spenders; the kind's
  decoded calls equal the kind's intent.
- `simulate.ts`: runs the exact bytes at the latest block through `chains` (`eth_simulateV1`, falling back to
  `eth_call` plus `debug_traceCall` where a chain lacks it), reads each token's balance change, and compares it with
  the review's bounds: outflow at most the confirmed maximum, inflow at least the confirmed minimum, nothing else
  leaves. A reverted simulation, or one outside the bounds, is refused.
- Pure functions take the call data and a read port; time and RPC are parameters, so a test needs neither.

## Pull requests

1. **Package and decoder core** (~350 lines): `package.json`, `intent`, the registry type, recursive decode of
   `multicall` and a registered leaf, `unknown-target` and undecodable refusals, property test against a naive
   flattening oracle.
2. **Uniswap v3 position manager kinds**: `mint`, `increaseLiquidity`, `decreaseLiquidity`, `collect`, `burn` decode
   back to `create`, `add`, `decrease`, `collect`, `close`; recipient and approval validation.
3. **Simulation and bounds**: the read port, balance-change extraction, bounds check, "differs from the review"
   refusal.
4. **Uniswap v4 actions** (`modifyLiquidities` action lists), then the swap routers, each with its decoder and check.

Each PR carries the rule from AGENTS.md: a kind ships only with its decoder and its balance-change check.

## Done when (from the issue)

Each kind decodes back to its intent; a simulation that fails or differs from the review is refused; an unknown call
target fails closed.

## Needed before PR 2

- The reviewed deployments and ABIs of the position manager (and later the routers) for the enabled chain. The repo
  holds only the v3 factory and the v4 pool manager. A deployment changes only through review, so I will not add one
  from memory.
- Confirmation that the write-path decisions still Proposed (trading signer, 7702 batches, operation groups) may be
  built against, or which of them to hold. This package is independent of the signer choice; the batch decoder (`execute`
  of the pinned delegate) waits for the 7702 decision.
