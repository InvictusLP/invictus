# observability

The logger and what keeps secrets out of it, plus the injectable clock. Tracing and metrics come later (T24).

## Commands

```sh
pnpm --filter @invictus/observability check-types
pnpm --filter @invictus/observability test
```

## Rules here

- `observability` imports nothing from the workspace. `pnpm run boundaries` enforces it.
- Every argument of every log call goes through `redact` before pino sees it; nothing writes to the output around the
  logger.
- A secret never reaches a log, a metric label or an error message (AGENTS.md at the root). The caller passes the
  values of its secret variables to `createLogger`; URL userinfo, key-bearing paths and query strings, and
  credential-named fields are removed whether or not they are listed.
- Time comes from a `Clock`, so a test fixes it.

## Lessons learned

- None yet.
