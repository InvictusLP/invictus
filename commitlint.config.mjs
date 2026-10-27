// ADR-0017: `type(scope): outcome`, the scope an app or package name, `deps` or `ci`.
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
  rules: {
    'scope-enum': [2, 'always', [...dirs('apps'), ...dirs('packages'), 'deps', 'ci']],
  },
};
