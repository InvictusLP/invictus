# Release and rollback

Use when a milestone's scope is met, or for a fix that must reach production (ADR-0154).

## Before

1. The release gate in [docs/verification](../verification/README.md) passes on the commit to release.
2. Choose the version: `0.x` by milestone until launch, `1.0.0` at launch; then a major for a breaking change to the
   API or data, a minor for features, a patch for fixes.
3. Write the rollback plan in the release's pull request or issue:
   - the digest now in production, which a rollback returns to;
   - whether every migration in this release lets that digest run (expand, migrate, contract, ADR-0067); if one does
     not, the release is split until it does;
   - the trigger: failed health or smoke checks, an SLO fast burn, or a SEV1 or SEV2 caused by the release.

## Release

1. The owner approves the release (ADR-0154), as the required reviewer of the GitHub environment (ADR-0067).
2. The deploy workflow runs migrations, rolls out api and web blue-green and restarts the other roles (ADR-0071).
3. It runs the smoke tests; on failure it returns to the previous digest by itself.
4. On success it tags the commit `vX.Y.Z` and publishes the notes generated from the commits since the last tag.
5. Watch the SLO dashboards: error rate, read latency at Cloudflare, head lag per chain (ADR-0075).

## Rollback

1. Approve a deployment of the previous digest; migrations are not reversed, since the previous image runs on them.
2. Confirm health and smoke checks pass, and that the alert or SLO burn that triggered it stops.
3. Open an incident if users were affected ([incident-response.md](incident-response.md)), and count the release as a
   change failure (ADR-0155).
