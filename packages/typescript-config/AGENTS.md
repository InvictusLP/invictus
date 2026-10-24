# typescript-config

The one strict TypeScript base every workspace extends (ADR-0008). It has no component spec: it holds configuration,
not behavior.

## Files

| File | Extended by |
| --- | --- |
| `base.json` | Every package and server app |
| `nextjs.json` | `apps/web` |
| `react-library.json` | React packages, if any |

## Rules here

- Strictness only rises: an option that loosens checking (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitReturns`) is never turned off here or overridden by a workspace (ADR-0008).
- A change here affects every workspace: run `pnpm check-types` at the root before committing.

## Lessons learned

- None yet.
