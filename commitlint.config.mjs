// ADR-0017: `type(scope): outcome`, the scope an app or package name, `decisions`, `deps` or `ci`.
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
  rules: {
    'scope-enum': [2, 'always', [...dirs('apps'), ...dirs('packages'), 'decisions', 'deps', 'ci']],
  },
};
