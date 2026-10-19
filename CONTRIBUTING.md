# Contributing

INVICTUS is proprietary (ADR-0003); contributions come from its maintainers. The working rules for people and agents
are in [CLAUDE.md](CLAUDE.md); this page shows the path a change takes.

<!-- diagram: delivery -->
```mermaid
%% How a change reaches main. ADR-0017, ADR-0020, ADR-0023, ADR-0151 to ADR-0153.
flowchart LR
  req[Requirement or issue] --> branch[Branch from main]
  branch --> tier{Tier}
  tier -->|complex: money, signing, auth| plan[Draft PR with its plan; threat model if a boundary moves]
  tier -->|trivial or standard| code
  plan --> approval{Owner approves the plan} --> code[Code, tests, docs]
  code --> hooks[Git hooks: Biome, commitlint, gitleaks]
  hooks --> pr[Pull request with goal, ids, tier, security impact, evidence]
  pr --> ci{CI passes}
  ci --> review{Reviewed by someone other than the author}
  review --> squash[Squash merge to main]
```

1. Start from a requirement in [docs/requirements](docs/requirements/README.md) or an issue (ADR-0151, ADR-0156).
2. Branch from `main`. Anything that moves money, signs or authenticates is complex: open a draft pull request with
   its plan first, and update [the threat model](docs/security/threat-model.md) if it touches a trust boundary
   (ADR-0152, ADR-0153).
3. Write the code, its tests and its documents together. The git hooks run Biome, commitlint and gitleaks on what
   changed (ADR-0020).
4. Open the pull request with the template filled: goal, ids served, tier, security impact and evidence.
5. CI must pass and someone other than the author must review it; `main` takes it as one squashed commit (ADR-0023).

Security issues are reported privately, as [SECURITY.md](SECURITY.md) says.
