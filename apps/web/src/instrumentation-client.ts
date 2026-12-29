// Runs in the browser before any of the app's code. The pages run under a CSP with no 'unsafe-eval'
// (scripts/shells.mjs); zod's compiled parsers would probe for eval on the first parse and trip a violation report on
// every load, so they are off and every schema runs as plain code.
import { config } from 'zod/v4/core';

config({ jitless: true });
