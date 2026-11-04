/// <reference path="./register-hooks.d.ts" />
import { register } from 'import-in-the-middle/register-hooks.mjs';

// Under ES modules a library's imports are patched only through a loader hook; without it the HTTP, pg, ioredis and
// undici instrumentations see nothing and no span is made. The hook runs on the application thread, which Node 26
// supports; a Node without that support fails here at start rather than running unobserved.
register();
