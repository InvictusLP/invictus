# Contributing

INVICTUS is proprietary (ADR-0003); contributions come from its maintainers. The working rules for people and agents
are in [AGENTS.md](AGENTS.md); this page shows the path a change takes.

```mermaid
%% How a change reaches main. ADR-0017, ADR-0020, ADR-0023, ADR-0151, ADR-0152, ADR-0171.
flowchart LR
  req[Requirement or issue] --> branch[Branch from main]
  branch --> tier{Tier}
  tier -->|complex| plan[Draft PR with its plan before code; threat model if a boundary moves]
  tier -->|trivial or standard| code
  plan --> code[Code, tests, docs]
  code --> hooks[Hooks: Biome, gitleaks, markdownlint, commitlint; on push, types and boundaries]
  hooks --> pr[Pull request with goal, ids, tier, security impact, evidence]
  pr --> ci{CI passes}
  ci --> review{Author's self-check with evidence}
  review -->|trivial or standard| squash[Squash merge to main]
  review -->|complex| owner{Owner approves on the PR} --> squash
```

1. Start from a requirement in [invictus-specs][requirements] or an issue (ADR-0151, ADR-0156).
2. Branch from `main` and choose the tier (ADR-0152). A change across several packages, a migration, a trust boundary,
   or anything that moves money, signs or authenticates is complex: open a draft pull request with its plan before
   code, and update [the threat model][threat-model] if it touches a trust boundary.
3. Write the code, its tests and its documents together. Hooks run Biome, gitleaks and markdownlint before a commit,
   commitlint on its message, and the type check and dependency-cruiser before a push (ADR-0020).
4. Open the pull request with the template filled: goal, ids served, tier, security impact and evidence.
5. CI must pass, and the author records a self-check against the plan, the ADRs and the requirements, with the
   commands run and their output; a complex change also needs the owner's approval on the pull request (ADR-0171).
   `main` takes it as one squashed commit (ADR-0023).

Security issues are reported privately, as [SECURITY.md](SECURITY.md) says.

[requirements]: https://github.com/frzxw/invictus-specs/blob/main/docs/requirements/README.md
[threat-model]: https://github.com/frzxw/invictus-specs/blob/main/docs/security/threat-model.md
