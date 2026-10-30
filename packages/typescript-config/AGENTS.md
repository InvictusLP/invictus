# typescript-config

The one strict TypeScript base every workspace extends. It holds configuration, not behaviour.

## Files

| File | Extended by |
| --- | --- |
| `base.json` | Every package and server app |
| `nextjs.json` | `apps/web` |
| `react-library.json` | React packages |

## Rules here

- Strictness only rises: an option that loosens checking (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitReturns`) is never turned off here or overridden by a workspace.
- A change here affects every workspace: run `pnpm check-types` at the root before committing.

## Lessons learned

- None yet.
