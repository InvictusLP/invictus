// `type(scope): outcome`, the scope an app or package name, `deps` or `ci`.
import { readdirSync } from 'node:fs';

const dirs = (parent) => {
  try {
    return readdirSync(parent, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
};

export default {
  extends: ['@commitlint/config-conventional'],
  // Dependabot writes "Bump ..." and has no setting for the case of its subject.
  ignores: [(message) => /^chore\((deps|ci)\): Bump /.test(message)],
  // Local merge commits keep commitlint's default ignores; a pull request title, the squashed commit, does not.
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: read by commitlint in CI, not by a turbo task.
  defaultIgnores: process.env.COMMITLINT_TITLE !== 'true',
  rules: {
    'scope-enum': [2, 'always', [...dirs('apps'), ...dirs('packages'), 'deps', 'ci']],
  },
};
