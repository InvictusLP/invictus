# Deploy and roll back

Production runs the images CI pushed to GHCR, by digest, on one Compose host. The release is its digests.

## Verify a candidate in staging

1. Use a separate staging host with `INVICTUS_ENV=staging` in its `.env` and its own Postgres, Redis, replica data
   or test fixtures, and secrets. Configure the staging edge and use only staging API, web, and provider credentials.
2. Choose a commit from `main` and its successful CI run. Record the full commit SHA and CI run URL. Assemble
   `digests.env` from the run's **Digest** step for changed backend apps. Keep the existing staging digest for each
   unchanged app. The same backend images can be promoted to production.
   The web image embeds the site and API origins. Set the GitHub repository variables `STAGING_SITE_ORIGIN` and
   `STAGING_API_ORIGIN` with the staging HTTPS origins. For an initial deployment or a web change, while the candidate
   is at the head of `main`, run `gh workflow run ci --ref main -f staging_web=true`. Check that the run's commit matches
   the candidate and use its `invictus-web-staging` digest for `INVICTUS_WEB_DIGEST`. Include that build's link alongside
   the staging record.
3. Follow the [deploy steps](#deploy), including the migration check, on the staging host. The start script loads
   the staging Compose limits from `.env`. Set `INVICTUS_COMPOSE_OVERLAY` for an optional RPC overlay.
4. Run the checks for the candidate. Verify health, a known pool on the staging web and API, and the worker/indexer
   path if affected. For that path, process a known staging event, verify its finalized row and read it back through
   the staging API. Save the evidence with the release candidate. A successful health check alone is insufficient.

### Record the deployment

From the checkout on the staging host, generate a Markdown record from the observed containers. Export
`CANDIDATE_SHA` and `CI_RUN_URL` from step 2. Use `pending` during validation and change it to `passed` or `failed`
after checking the evidence.

```bash
set -o pipefail
docker compose --env-file .env \
  -f infra/compose/compose-base.yaml -f infra/compose/production.yaml -f infra/compose/staging.yaml \
  ${INVICTUS_COMPOSE_OVERLAY:+-f "$INVICTUS_COMPOSE_OVERLAY"} \
  --profile apps ps --all --format json |
  node tooling/scripts/deployment-record.mjs staging "$CANDIDATE_SHA" "$CI_RUN_URL" pending > staging-record.md
```

The record contains the observation time, candidate commit, CI link, service readiness, observed application image
digests, and the operator's smoke test result. The command exits nonzero for missing or unready services, unpinned or
mismatched images, or a smoke test that has not passed. Attach the record and the evidence link to the release issue or
draft release. After promotion, use `production` in the record command and omit the staging Compose file. Compare the
observed production backend digests with the approved staging record. Keep both records with the release.

## Deploy

1. Take the digests of the apps that changed from the `Digest` step summary of CI's run on `main`. Write them, one per
   line, to a file on the server: `INVICTUS_API_DIGEST=sha256:…` (also `WORKER`, `INDEXER`, `WEB`). Leave an app out to
   keep its current digest.
2. Apply the database migrations the release needs first. The deploy script does not run them, and no production Compose
   service does.
3. `sh tooling/scripts/deploy.sh --dry-run digests.env` verifies every digest and prints what would change.
4. `sh tooling/scripts/deploy.sh digests.env` verifies again, saves the digests it replaces in `.deploy-previous`,
   writes the new ones into `.env` and runs `tooling/scripts/production-up.sh`, which waits for every healthcheck.
5. Check the running services with `docker compose ps` using the same Compose files and profiles as the deployment.
   Run the smoke checks and attach the deployment record.

A digest with no signature from CI's workflow on `main` (cosign, keyless: this repository, `ci.yml`, `refs/heads/main`)
is refused before `.env` changes. Do not work around a refusal: build and push the image through CI. An image signed
while the repository had another name carries that path in its signature: set `DEPLOY_REPO` to it (such as
`DEPLOY_REPO=InvictusLP/app`) for the deploy or rollback command.

## Roll back

`sh tooling/scripts/deploy.sh --rollback` verifies `.deploy-previous` again, swaps it with the current digests and starts
them. Run it again to return to the newer ones. Only the four digest lines of `.env` change.

A rollback does not undo a migration. A release whose migration is not backward compatible is rolled forward.

## Check the script itself

`pnpm run check:deploy` runs its tests (a refused digest changes nothing, a dry run writes nothing, a rollback restores
the previous digests) with a stand-in verifier and start command.
