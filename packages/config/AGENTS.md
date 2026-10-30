# config

What a process reads at start and while it runs: environment fragments composed per process, and tunable settings
read from `system.settings` with a default and a schema each.

## Commands

```sh
pnpm --filter @invictus/config check-types
pnpm --filter @invictus/config test
```

## Rules here

- `config` imports only `contracts` from the workspace (`invictusEnv`, the one list of environment names) and does no
  I/O of its own: the environment and the settings rows are passed in. `pnpm run boundaries` enforces the first.
- `INVICTUS_ENV` (`local`, `staging`, `production`) is required and has no default; `NODE_ENV` never tells
  environments apart. It lives in `baseEnv`, which every process composes.
- A missing or malformed variable fails start naming the variable, never its value. Secrets come only from the
  environment.
- A boolean variable is an explicit `'true'`/`'false'` choice: `z.coerce.boolean()` turns a missing variable into
  `false` and is not used.
- A setting that is missing or fails its schema falls back to its default and reports the key; a settings read that
  fails keeps the last good values.

## Lessons learned

- None yet.
