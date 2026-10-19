# CS-018: ui

- Path: `packages/ui`
- Status: Planned, no code yet
- Satisfies: NFR-050, NFR-051, NFR-053
- Constrained by: ADR-0024, ADR-0124, ADR-0125, ADR-0174

## Responsibility

React components and design tokens shared by `web` and `admin`, moved out of `web` when `admin` needs its first screen.

## Interface

- Components on shadcn and Radix, styled with Tailwind over design tokens held as CSS variables.
- Value displays that render a value's state: exact, stale with its age, unavailable with its reason, disputed.

## Depends on

`core`, `contracts`.

## Invariants

- Imported only by `web` and `admin`; imports only `core` and `contracts`.
- Holds no data fetching and no app state; a component renders what it is given.
