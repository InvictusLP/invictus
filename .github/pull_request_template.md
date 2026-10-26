<!-- markdownlint-disable-file MD041 -->
<!-- Title: type(scope): outcome. Sections follow ADR-0152 and ADR-0171. -->

## Summary

<!-- What changes and why, in one or two sentences. -->

Closes #
Serves: <!-- requirement and ADR ids, e.g. FR-012, ADR-0112 -->

## Type of change

- [ ] Bug fix
- [ ] Feature
- [ ] Refactor or chore
- [ ] Docs or decisions
- [ ] Breaking change or migration

Tier: <!-- trivial | standard | complex. Moves money, signs or authenticates = complex: open as draft with a plan
(invictus-specs docs/templates/plan.md) and wait for the owner's approval. -->

## Security impact

<!-- None, or the trust boundary it touches and the threat-model update. -->

## How it was tested

<!-- Commands run, exit codes and the runner's summary lines; failure paths tried; what was not run. -->

## Screenshots

<!-- UI changes only. -->

## Checklist

- [ ] Self-reviewed against the plan, ADRs and requirements
- [ ] Around 400 changed lines or fewer, excluding generated code and lockfiles
- [ ] Tests cover the behaviour changed; the contract changed with its code
- [ ] No invented values; amounts are `bigint` in code and decimal strings on the wire
- [ ] New dependencies are at least seven days old with an allowed licence
- [ ] Deliberate debt has a `debt` issue
