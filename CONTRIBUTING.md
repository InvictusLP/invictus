# Contributing

The rules that bind every change are in [AGENTS.md](AGENTS.md); this page is the workflow around them. Access, your
first day and the organisation's shared conventions are in the
[handbook](https://github.com/InvictusLP/handbook).

## Before you start

- Every change has an issue. Find it in the [project](https://github.com/orgs/InvictusLP/projects/2) or open one with a
  template; give it the milestone it belongs to.
- Read the `AGENTS.md` nearest to the code you change, then the owner of the concept (its code, exports and tests).

## Branches and commits

- Branch from `main` as `<user>/<topic>`. Never rewrite a pushed branch or force-push; merge `main` into it.
- Commit messages and pull request titles: `type(scope): outcome`, where the scope is an app or package name, `deps`
  or `ci` (commitlint checks it). Body lines are at most 100 characters.
- The git hooks run Biome, markdownlint and gitleaks before a commit, and type checks and boundaries before a push.

## Pull requests

- About 400 changed lines; a larger change goes up as stacked pull requests.
- Follow the template: what changed, the Security impact, how it was tested with each command's result, and
  `Closes #N` on the pull request that finishes an issue (`Part of #N` otherwise).
- Every pull request opens as a draft and is marked ready once its Done-when checks pass locally.
- A change that moves money, signs or authenticates also includes its plan and threat model, and waits for a
  maintainer's approval before it is marked ready.
- Run before marking ready:

  ```sh
  pnpm lint && pnpm check-types && pnpm test && pnpm run boundaries && pnpm exec knip && pnpm run lint:md
  ```

## Review and merge

- CodeRabbit reviews every pull request. Every thread is fixed or answered with a reason, then resolved.
- A pull request merges only when its `ci` run (`.github/workflows/ci.yml`, triggered by `pull_request`) is green on
  its latest commit. This is a convention until GitHub can require the check; see the two paragraphs below.
- The `ci` run on a pull request checks the packages the pull request affects. `main` is checked again after each
  merge, and CI then publishes the images.
- `main` takes squash merges only, with linear history and no direct or force pushes. An organisation ruleset enforces
  this where the GitHub plan allows; until it does, maintainers hold to it by hand.

GitHub cannot enforce the `ci` check on this private repository today: branch protection and rulesets return HTTP 403
on the current free plan, so nothing stops a merge before a green run. The merge rule above is therefore kept by the
maintainers, and the landing script they use checks for a green `ci` run before it merges.

The owner chooses one of two ways to make the check required: (a) move the organisation to GitHub Team, which enables
required checks on private repositories, or (b) make the repository public. For a repository that stays private, (a)
is the recommended option; its cost is the owner's to weigh.

## Releases

A release is cut when its milestone closes, with `tooling/scripts/release.sh <version>`; notes come from the labels the
merge adds (`.github/release.yml`).

Review web changes on their PR preview and use staging to test a selected commit from `main` across the full stack.
Staging and production keep a deployment record with the candidate commit, observed image digests and smoke test
result. See [Deploy and roll back](infra/runbooks/deploy.md).
