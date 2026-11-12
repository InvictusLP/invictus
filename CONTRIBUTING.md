# Contributing

The rules that bind every change are in [AGENTS.md](AGENTS.md); this page is the workflow around them.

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
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:f84a8417cc5338c1a571262bae3b5ccd7b1623c2eff9601ff0559b39a9ad550d -->

- Every pull request opens as a draft and is marked ready once its Done-when checks pass locally.
- A change that moves money, signs or authenticates also includes its plan and threat model, and waits for a
  maintainer's approval before it is marked ready.

<!-- /coderabbit-ai-generated:v1 -->
- Run before marking ready:

  ```sh
  pnpm lint && pnpm check-types && pnpm test && pnpm run boundaries && pnpm exec knip && pnpm run lint:md
  ```

## Review and merge

- CodeRabbit reviews every pull request. Every thread is fixed or answered with a reason, then resolved.
- GitHub Actions does not run on pull requests. A maintainer re-runs the full gate (tests, build, licences, audit,
  secrets, Compose) on the branch and squash-merges; CI then checks `main` and publishes the images.
- `main` is protected: linear history, squash merges only, no direct pushes.

## Releases

A release is cut when its milestone closes, with `tooling/scripts/release.sh <version>`; notes come from the labels the
merge adds (`.github/release.yml`).
