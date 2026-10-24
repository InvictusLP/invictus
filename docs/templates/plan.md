# Plan: {title}

<!-- ADR-0152: a complex change opens as a draft pull request with this plan before code. Paste it into the pull
     request's Plan section, or link this file from it. -->

- Tier: complex
- Serves: {FR-, NFR-, US- ids}
- Constrained by: {ADR ids}
- Components: {CS- ids whose specs change}

## Summary

{One sentence: what this change does and why.}

## ADR guardrails

| ADR | Decision in one line | How the plan respects it |
| --- | --- | --- |

A conflict with an ADR stops the plan: change the plan, or propose a superseding ADR first.

## Security

{"None, because …", or one row per concern.}

| Concern | Control | Where it lands |
| --- | --- | --- |

Trust boundary touched: {none, or which one; the threat model is updated in the same pull request}.

## Steps

1. {File or package, what changes, which test covers it.}

## Tests

| Test | Covers | Includes failure and boundary cases |
| --- | --- | --- |

## Risks and rollback

- {What could break, who would notice, how it is undone.}
- Migrations: {none, or expand / migrate / contract and whether the previous image still runs.}
