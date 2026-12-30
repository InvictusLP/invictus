# Deploy and roll back

Production runs the images CI pushed to GHCR, by digest, on one Compose host. The release is its digests.

## Deploy

1. Take the digests of the apps that changed from the `Digest` step summary of CI's run on `main`. Write them, one per
   line, to a file on the server: `INVICTUS_API_DIGEST=sha256:…` (also `WORKER`, `INDEXER`, `WEB`). Leave an app out to
   keep its current digest.
2. Apply the database migrations the release needs first. The deploy script does not run them, and no production Compose
   service does.
3. `sh tooling/scripts/deploy.sh --dry-run digests.env` verifies every digest and prints what would change.
4. `sh tooling/scripts/deploy.sh digests.env` verifies again, saves the digests it replaces in `.deploy-previous`,
   writes the new ones into `.env` and runs `tooling/scripts/production-up.sh`, which waits for every healthcheck.
5. Check `docker compose -f infra/compose/compose-base.yaml -f infra/compose/production.yaml ps`: every service `healthy`.

A digest with no signature from CI's workflow on `main` (cosign, keyless: this repository, `ci.yml`, `refs/heads/main`)
is refused before `.env` changes. Do not work around a refusal: build and push the image through CI.

## Roll back

`sh tooling/scripts/deploy.sh --rollback` verifies `.deploy-previous` again, swaps it with the current digests and starts
them. Run it again to return to the newer ones. Only the four digest lines of `.env` change.

A rollback does not undo a migration. A release whose migration is not backward compatible is rolled forward.

Before the Rust indexer writes to a chain again after the TypeScript indexer did, follow
`infra/runbooks/indexer-handover.md`.

## Check the script itself

`pnpm run check:deploy` runs its tests (a refused digest changes nothing, a dry run writes nothing, a rollback restores
the previous digests) with a stand-in verifier and start command.
