# Documentation

Every document in the repository, by the phase of delivery it serves. The phases follow the agentic SDLC practice of
Prepare, Define, Design, Develop, Verify, Release and Operate; the rules for each are ADRs.

| Phase | Documents | State |
| --- | --- | --- |
| Prepare | [AGENTS.md](../AGENTS.md), [CONTRIBUTING.md](../CONTRIBUTING.md), [README.md](../README.md), tooling (ADR-0004 to ADR-0023) | Done, except test tooling, added with the first package (ADR-0016) |
| Define | [requirements](requirements/README.md): FR, NFR, user stories, traceability, open gaps | Written; the owner's scope sign-off is pending |
| Design | [decisions](decisions/README.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [design](design/README.md) with the [data model](design/data-model.md), [data flow](design/data-flow.md) and [API](design/api.md), [pipeline](design/pipeline.md), [security](security/threat-model.md) | Written; ADR-0181 (ranking and scoring) stays Proposed until its weights are calibrated (G-13) |
| Develop | [delivery plan](plan/README.md): 35 work packages from the indexer to the screens, by milestone; [pull request template](../.github/pull_request_template.md), [plan template](templates/plan.md), component specs | Planned; the first slice is WP-01 to WP-13 (ADR-0119) |
| Verify | [verification](verification/README.md): levels of testing and the release gate | Gate defined; no tests yet |
| Release | [release and rollback](runbooks/release.md) | Defined; no release yet |
| Operate | [runbooks](runbooks/README.md), [SECURITY.md](../SECURITY.md), [postmortem template](templates/postmortem.md), [secrets](security/secrets.md), [data inventory](security/data-inventory.md) | Defined; nothing in production |

## Operating rhythm

| When | What | Decided by |
| --- | --- | --- |
| Every pull request | Plan for complex changes, the author's self-check with evidence, the owner's approval when complex | ADR-0152, ADR-0171 |
| Weekly | Triage of open issues | ADR-0156 |
| Monthly | DORA metrics with the error budgets | ADR-0155, ADR-0075 |
| Every 90 days | Rotation of each secret | ADR-0038 |
| Before user data exists, within 30 days before launch, then quarterly | Restore drill | ADR-0073 |
| After a SEV1 or SEV2 | Postmortem within five days; a standing rule if one applies | ADR-0076, ADR-0157 |

## Templates

[ADR](templates/adr.md), [plan](templates/plan.md), [component spec](templates/component-spec.md),
[dependency interface](templates/dependency-interface.md), [postmortem](templates/postmortem.md),
[pull request](../.github/pull_request_template.md), [issues](../.github/ISSUE_TEMPLATE) (bug, feature, debt, security).
