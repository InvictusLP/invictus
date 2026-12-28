# Solana event replay

`invictus-carbon-events` contains the Rust decoder for the four recorded Solana swap event layouts.
`cargo test --locked -p invictus-carbon-events` runs the replay against the protocol fixtures.

To verify the checked-in readers, build the [pinned Carbon generator](https://github.com/sevenlabs-hq/carbon/tree/e901103c93833c9c79407cb4321561e30796ad51)
with `corepack pnpm install --frozen-lockfile --ignore-scripts` and `corepack pnpm -r build`. Run
`bash apps/indexer/solana-rust/regenerate.sh /path/to/carbon --check` from the repository root.
Without `--check`, the script updates the readers and fingerprints from the protocol IDLs. Review the output and rerun
the replay.

Run `node tests/fixtures/generate.mjs` here to refresh the transaction vectors from the TypeScript indexer.
Keep the protocol recordings independent. Check both event and transaction parity after a decoder change.
