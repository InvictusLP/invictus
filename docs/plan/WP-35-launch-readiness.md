# WP-35: Launch readiness

- Milestone: 1.0
- Stage: all stages
- Tier: standard
- Components: [CS-008](../design/components/CS-008-observability.md), [DI-010](../design/interfaces/DI-010-hosting.md)
- Needs: [WP-31](WP-31-admin-app.md), [WP-32](WP-32-compliance-and-first-run.md), [WP-33](WP-33-bridge.md),
  [WP-34](WP-34-protocol-breadth.md)
- Delivers: NFR-006, NFR-012, NFR-013, NFR-042, NFR-072
- Constrained by: ADR-0073, ADR-0076, ADR-0077, ADR-0078

## Goal

Prove the system holds twice the expected peak, recovers from failures and restores from backups before it opens to the
public.

## Scope

In:

- Load and 24-hour soak, failure drills, restore drill, incident drill, budget alerts.

Out:

- Nothing beyond what is listed under In.

## Read first

- ADR-0073, ADR-0076, ADR-0077; [runbooks](../runbooks/README.md).

## Steps

1. Run the load test at 2,000 concurrent users and 400 requests a second.
2. Run the soak for 24 hours.
3. Kill each dependency in a drill.
4. Restore from B2 within an hour with at most five minutes lost.
5. Run a breach notification drill.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `docs/launch-drills` | reports |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Load and soak | load | NFR-006 |
| Restore drill | drill | NFR-012 |
| Failure drills | drill | NFR-013 |
| Breach notification within 3×24 hours to users and the authority, 72 hours to the EU | drill | NFR-042 |
| Each paid service alerts at 50%, 80% and 100% of its budget | drill | NFR-072 |

## Done when

- [ ] Each drill's report is committed; the release gate for 1.0 passes.

## Risks and rollback

- Rollback: not applicable.
