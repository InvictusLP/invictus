# WP-19: Ranking and scoring

- Milestone: 0.2
- Stage: transform
- Tier: complex: it changes what users are shown first
- Components: [CS-003](../design/components/CS-003-worker.md), [CS-013](../design/components/CS-013-data.md)
- Needs: [WP-16](WP-16-discover-complete.md)
- Delivers: FR-002
- Constrained by: ADR-0110, ADR-0103, ADR-0181 (Proposed until this package closes G-13)

## Goal

Calibrate and accept ADR-0181, then order Top, Trending and New by stored scores with security gates.

## Scope

In:

- Calibration on recorded tail data and a labelled set of wash-traded and organic pools.
- Security grade per token and pool; organic score 0 to 100 with its signals; trending score.
- Weights in `system.settings` (`ranking.weights`); `min_organic` on the pool list.
- Data model change: organic score, grade and signals on `pool_windows`.

Out:

- Copy-trading ranking (1.2).

## Read first

- ADR-0181; [data-model.md](../design/data-model.md) `pool_windows` and `system.settings`.

## Steps

1. Build the labelled set and record its sources.
2. Compute the signals on recorded data; fit weights and thresholds; write the calibration report.
3. Owner reviews; ADR-0181 becomes Accepted with the weights; FR-002 is no longer partly awaiting.
4. Store scores with each window refresh; lists read stored scores only.
5. Expose `min_organic` and show the grade and its reasons on the pool page.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `docs/ranking-calibration` | report and accepted ADR |
| 2 | `feat/data-scores` | scores |
| 3 | `feat/api-trending` | tabs and filter |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Every list position explained by stored signals | unit | ADR-0181 |
| A blocked token never appears in any list | integration | ADR-0110 |
| Top, Trending and New with TVL, volume and timeframe filters return stored order | contract | FR-002 |

## Done when

- [ ] ADR-0181 Accepted with its weights; Trending live.

## Security

- Trust boundary: server to third parties. Wash trading or a provider's figure can lift a pool into Top or Trending:
  scores come only from stored signals, and blocked tokens never rank (ADR-0110). Threat-model row "Wash
  trading lifts a pool in the lists" in [the threat model](../security/threat-model.md).

## Risks and rollback

- Rollback: Trending falls back to Top; weights are a setting, changed without a deploy.
