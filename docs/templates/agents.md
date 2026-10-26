<!-- Saved as {apps|packages}/{name}/AGENTS.md with the first code there, beside a CLAUDE.md that holds only
     "@AGENTS.md" (ADR-0172). Keep it short: what applies everywhere stays in the root AGENTS.md. -->

# {name}

{One sentence: what this app or package does.} Spec: `docs/design/components/CS-NNN-{name}.md`, linked once it exists.

## Read first

- {The ADR, FR and spec ids that govern this folder; agents read these instead of searching `docs/`.}

## Commands

```sh
pnpm --filter @invictus/{name} test
pnpm --filter @invictus/{name} check-types
```

## Boundaries

- Imports: {the workspace packages it may use, from ADR-0174}.
- Imported by: {who uses it}.

## Rules here

- {A rule that applies only in this folder, with its ADR.}

## Lessons learned

- None yet.
