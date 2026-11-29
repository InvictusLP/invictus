// A deliberate violation: `web` may import only `schemas`, `core` and `ui`, so this import of `packages/db` must be
// reported under `web-only-schemas-core-and-ui`. tooling/depcruise/boundaries.test.mjs copies it into a scratch tree
// laid out like the repository and checks that the rule fires.
import { db } from '../../../packages/db/src/index';

export const rows = db;
