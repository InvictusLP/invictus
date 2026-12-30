# Local Robinhood sample

From the repository root with Docker Compose 2.24.4 or newer, stop other isolated Rust projects
(they share a fixed Postgres subnet), then run:

```sh
sh infra/compose/robinhood.sh
```

This builds the images one at a time, migrates and seeds the isolated `invictus-robinhood` database,
then starts the Rust services and the mock-off export. Open the printed `http://127.0.0.1:3000/`
address, not `localhost`. Set `INVICTUS_RUST_WEB_PORT` before running to change both the published
port and the API's allowed origin. Only the isolated preview sends `/v1/` and `/v1/live` to `api:8080`.

The indexer starts at the current head on an empty database, or resumes its own checkpoint. It reads
Robinhood only, for 90 seconds (plus bounded drain), at most 100 blocks per log range, on the existing
call budget. `worker-history` runs `token-metadata` against the same public HTTPS node for 135 seconds
to let new tokens finish their bounded retries. No key, wallet or transaction is involved. Without
the optional `robinhood.yaml` both the worker and the web can start offline.

Refresh Discover after the command finishes. The API, web and offline workers stay up. This is a sample,
not a live tip or an independent audit. A quiet range may contain no pools. Check the printed head,
card count and missing metadata before interpreting an empty page: the API omits cards without both
token references. The command lists up to 60 tokens with no usable value stored for the named fields.
It never supplies a fallback. No head means no confirmed progress; inspect the indexer logs.

Use `sh infra/compose/robinhood.sh --no-build` to take another sample with the same images.
`sh infra/compose/robinhood.sh down` stops the project and keeps its volumes.
