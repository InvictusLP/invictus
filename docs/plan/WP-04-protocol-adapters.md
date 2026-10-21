# WP-04: Protocol adapters for Uniswap v3 and v4

- Milestone: 0.1
- Stage: transform
- Tier: complex: its math decides what a user's position is worth
- Components: [CS-011](../design/components/CS-011-protocols.md)
- Needs: [WP-01](WP-01-foundations.md)
- Delivers: FR-053, NFR-021
- Constrained by: ADR-0085, ADR-0099, ADR-0100, ADR-0101, ADR-0102, ADR-0110, ADR-0118

## Goal

Decode every Uniswap v3 and v4 event and compute pool prices, position values and uncollected fees exactly as the
contracts do, on Robinhood first.

## Scope

In:

- `packages/protocols` with the concentrated-liquidity math family (pure `bigint`) and adapters `uniswap/v3` and
  `uniswap/v4`.
- ABIs from Sourcify, then Etherscan v2, then Blockscout, committed with source, match and date (ADR-0100).
- Robinhood deployments with addresses verified at the official source; v4 hook registry with flags.
- Golden vectors from `invictus-research/2026-10-selective-indexing` (708 of 708 positions exact).

Out:

- Other families and variants (WP-34).
- Transaction building (WP-10, in `transactions`).

## Read first

- [CS-011](../design/components/CS-011-protocols.md), ADR-0100, ADR-0102, ADR-0110 (hooks fail closed), ADR-0118.
- `invictus-research/2026-10-abi-sources`, `2026-10-selective-indexing` (`results/verify-positions*.jsonl`).

## Steps

1. Port tick math, sqrt price, liquidity amounts and fee growth inside a range as pure functions with explicit rounding,
   matching the Solidity integer semantics.
2. Write decoders for Swap, Mint, Burn, Collect (v3), ModifyLiquidity, Swap, Initialize (v4), PoolCreated and Initialize
   as creation events; each decoder returns a typed event with block hash, transaction hash and its ordinal within
   the transaction (ADR-0184).
3. Write the position model per variant: NFT positions through the position manager for v3, position keys and the
   PositionManager for v4.
4. Record v4 hooks with their permission flags; mark pools whose hook runs before a swap or returns a delta as not
   checked, so actions on them fail closed (ADR-0110).
5. Add the deployments of Robinhood with their deployment blocks, and the action matrix of ADR-0118 with every action
   disabled until its recorded full cycle.
6. Turn the golden vectors into tests; add fast-check properties for the math.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/protocols-cl-math` | math family and properties |
| 2 | `feat/protocols-uniswap-v3` | v3 adapter, ABIs, decoders, vectors |
| 3 | `feat/protocols-uniswap-v4` | v4 adapter, hooks registry, vectors |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Golden vectors: position value and fees equal the contract to the wei | unit | NFR-021 |
| Math properties: amounts never exceed liquidity bounds; rounding favors the pool | property | NFR-020 |
| Every decoder parses real logs of every kind it handles and refuses arbitrary bytes | unit, fuzz | ADR-0100 |
| A hooked pool with a before-swap hook is reported as not checked | unit | FR-053, ADR-0110 |

## Done when

- [ ] `pnpm --filter @invictus/protocols test` at 100% of branches in position and fee math (ADR-0016).
- [ ] Every ABI file has its source, match and date; no fetch at runtime.

## Security

- Trust boundary: server to RPC providers and third parties. A wrong ABI, IDL or math values every position wrongly:
  ABIs and IDLs come only from verified sources, committed with their match (ADR-0100), and math is proven against
  the contracts (ADR-0102). Threat-model row "An adapter decodes or values a position wrongly" in
  [the threat model](../security/threat-model.md).

## Risks and rollback

- A hook changes deltas on removal: such pools are valued by simulation and marked unverified (ADR-0102).
- Rollback: adapters are versioned with their tests; a wrong adapter is disabled by the action matrix.
