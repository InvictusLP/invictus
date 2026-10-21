# WP-13: Slice gate

- Milestone: 0.1
- Stage: all stages
- Tier: complex: first production deployment
- Components: [CS-008](../design/components/CS-008-observability.md), [DI-010](../design/interfaces/DI-010-hosting.md)
- Needs: [WP-12](WP-12-web-move-in.md)
- Delivers: NFR-010, NFR-014, NFR-033, NFR-065, NFR-070, NFR-071
- Constrained by: ADR-0040, ADR-0062 to ADR-0075, ADR-0078, ADR-0090, ADR-0154, ADR-0162

## Goal

Deploy the slice to production behind Cloudflare, prove every route's fields and the cost against the model, and pass
the release gate with the owner's verification.

## Scope

In:

- The Droplet by OpenTofu, Caddy, Compose with pinned images, the registry, Tailscale, backups to B2.
- The image of ADR-0069 and the deploy workflow of ADR-0071 with migrations first and smoke tests.
- Telemetry to Grafana Cloud and Sentry, alerts to Telegram, budget alerts.
- The full read-back of every route (G-16) and the cost report against the model.

Out:

- Public opening: production stays behind the maintainers' allowlist (ADR-0068).

## Read first

- [release runbook](../runbooks/release.md), ADR-0062 to ADR-0075, ADR-0162; [verification](../verification/README.md).

## Steps

1. Provision the Droplet and its firewall with OpenTofu; join it to the tailnet; no public SSH.
2. Run Postgres, PgBouncer, both Redis, Caddy and the apps by Compose; origin accepts Cloudflare only.
3. Build the image in CI from `main`, push by digest, deploy after approval with migrations first and blue-green api and
   web.
4. Wire telemetry, Sentry source maps, synthetic checks, Healthchecks.io pings and alert routes.
5. Set budget alerts at 50%, 80% and 100% on dRPC, Alchemy, Privy, Grafana and Sentry.
6. Run the read-back of every route as the `api` role and commit the report.
7. Compare a week of call counts with the cost model; record the result.
8. Open the release issue with each gate item shown by its command and output; tag 0.1.0 after the owner verifies.

## Pull requests

| # | Branch | Holds |
| --- | --- | --- |
| 1 | `chore/infra-tofu` | Droplet, firewall, DNS |
| 2 | `ci/image-deploy` | image build and deploy workflow |
| 3 | `chore/telemetry` | exporters, alerts, synthetic checks |
| 4 | `docs/slice-evidence` | read-back and cost reports |

## Tests

| Test | Level | Proves |
| --- | --- | --- |
| Smoke after every deploy: a pool, a candle series and a session | smoke | ADR-0016 |
| A bad deploy returns to the previous digest | drill | NFR-014 |
| Restore drill from B2 before user data exists | drill | NFR-012, ADR-0073 |
| SLO burn-rate alerts fire on a forced error rate | drill | NFR-010 |
| External scan: WAF, rate limits, strict headers; the origin refuses non-Cloudflare | scan | NFR-033 |
| The release issue shows the production build, executed tests and validated stories | release | NFR-065 |
| A forced cost regression alerts within a day | drill | NFR-070 |
| Robinhood's daily tail cost against the model | recorded run | NFR-071 |

## Done when

- [ ] The release issue shows the build, the executed tests, coverage, and US-003 and US-005 passing, each with its
  command and output (ADR-0162).
- [ ] The read-back report has no missing field; the cost report is within the model.
- [ ] The owner opens the slice in production and verifies it.

## Security

- Trust boundaries: internet to origin and maintainer to server; the threat model rows are checked.

## Risks and rollback

- Rollback: previous digest; a migration is never down, the previous image runs on the expanded schema.
