# ui

`@invictus/ui`: the components, design tokens and shell (layout, navigation frame, theme, empty, loading and error
states) shared by the web and the console.

Planned: this folder holds only its guidance until its first task adds `package.json` and code.

## Commands

```sh
pnpm --filter @invictus/ui check-types
pnpm --filter @invictus/ui test
```

## Rules here

- Imports only `core` and `contracts`; only `web` and `console` import it (enforced by boundaries).
- It is created by moving components out of the web when the console needs its first screen, not before.
- A change to the shell is tested in both apps.

## Lessons learned

- None yet.
