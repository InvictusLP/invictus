# WP-14: The other EVM chains

- Milestone: 0.2
- Stage: extract
- Tier: standard
- Components: [CS-004](../design/components/CS-004-indexer.md), [CS-010](../design/components/CS-010-chains.md),
  [CS-011](../design/components/CS-011-protocols.md)
- Needs: [WP-13](WP-13-slice-gate.md)
- Delivers: FR-120
- Constrained by: ADR-0084, ADR-0088, ADR-0093, ADR-0099, ADR-0101, ADR-0113, ADR-0114, ADR-0115, ADR-0182

## Goal

Bring Ethereum, BSC, Base, Arc and HyperEVM into the same pipeline as Robinhood for the Uniswap deployments of ADR-0099,
read-only.

## Scope

In:

- Probe reports per chain and endpoint.
- Registry scans and tails: `newHeads` on Ethereum, Base and HyperEVM; range polls on BSC and Arc.
- Block pinning by hash, and by number on HyperEVM.
- Anchors, tiers and reference routes per chain.

Out:

- Other protocols than Uniswap (WP-34).
- Actions on these chains (WP-24).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): head
  sources, cadence and cost per chain, fallbacks fault-tested on all six EVM chains.
- ADR-0093 (cadence by block time), ADR-0088 (HyperEVM by number), ADR-0099; `invictus-research/2026-10-etl-e2e` lag per
  chain (Base 0.24 s to Ethereum 2.39 s p50).

## Steps

1. Run the probe on every endpoint of each chain and commit the reports.
2. Add the Uniswap deployments of each chain with verified addresses and deployment blocks.
3. Run each registry scan; verify factories; read token metadata once.
4. Start each tail with its cadence; HyperEVM reads archive only on endpoints whose answers equal dRPC.
5. Load anchors and tiers per chain (Robinhood stock tokens only through its official list).
6. Compare each chain's 24-hour cost with the model and adjust budgets.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/chains-probe-evm` | probe reports and profiles |
| 2 | `feat/indexer-ethereum-base` | deployments and tails |
| 3 | `feat/indexer-bsc-arc-hyperevm` | deployments and tails |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Each tail survives restart and reorg on a fork | fork | NFR-015 |
| 24-hour run per chain within its head-lag tolerance | recorded run | NFR-011, FR-120 |

## Done when

- [ ] Every chain shows in `/v1/chains` with head lag within tolerance over 24 hours.
- [ ] Cost per chain is recorded against the model (NFR-071).

## Risks and rollback

- HyperEVM endpoints answer old state wrong without error: archive reads are limited to probed endpoints.
- Rollback: a chain is switched off in configuration; its data resumes complete on restart.
