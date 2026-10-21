# WP-15: Solana with Meteora DLMM

- Milestone: 0.2
- Stage: extract
- Tier: standard
- Components: [CS-004](../design/components/CS-004-indexer.md), [CS-010](../design/components/CS-010-chains.md),
  [CS-011](../design/components/CS-011-protocols.md)
- Needs: [WP-13](WP-13-slice-gate.md)
- Delivers: FR-120
- Constrained by: ADR-0085, ADR-0094, ADR-0095, ADR-0100, ADR-0102, ADR-0182

## Goal

Follow Meteora DLMM pools on Solana over Triton's gRPC stream, with Helius as the fallback and the degraded mode
measured, read-only.

## Scope

In:

- Triton One account and probe (gap G-15), Helius Free key, dRPC for unary fallback.
- Codama decoders from the on-chain Anchor IDL; DLMM bin math ported, not the SDK.
- Per-pool stream for pools with positions, viewers or in the top 200 by volume.
- The degraded mode: account notifications and gap reads; `finalized` pruning every 30 s.

Out:

- DAMM v2, Raydium (WP-34).
- Solana actions (WP-24).

## Read first

- `invictus-research/2026-10-etl-e2e` (2026-10-21; the owner keeps it ahead of the ADRs until this package): Solana
  source order measured below Triton (Helius, Alchemy's streaming host), dataSlice, failover.
- ADR-0182, ADR-0094, ADR-0095; `invictus-research/2026-10-solana-tail-and-denim`, `2026-10-rpc-tiers` §4.

## Steps

1. Open the Triton account, deposit $125, run the probe: latency, Dragon's Mouth on the shared plan, transaction version
   1, archive answers against Helius. Commit the report.
2. Generate decoders with Codama from the IDL; port DLMM bin math; test against recorded transactions.
3. Run the tail per pool over gRPC at `confirmed`; prune rows of slots not finalized.
4. Fail over to Helius `accountSubscribe` and gap reads when Triton is down; measure lag in a drill.
5. Read every transaction with `maxSupportedTransactionVersion: 1`.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `feat/chains-solana` | Solana transport and probe |
| 2 | `feat/protocols-meteora-dlmm` | decoders and bin math |
| 3 | `feat/indexer-solana` | stream tail, degraded mode, pruning |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Swaps equal a replay of the same slots | replay | FR-120 |
| Positions equal `simulateTransaction` of a withdrawal | unit on recorded accounts | NFR-021 |
| Failover drill to Helius | drill | NFR-013 |

## Done when

- [ ] The probe report and the failover drill are committed; if the degraded lag is too long, Helius moves to Developer
  and the cost model is updated.

## Risks and rollback

- Triton's shared plan lacks a method we need: that method goes to Helius by its probe.
- Rollback: Solana is switched off; nothing else depends on it.
