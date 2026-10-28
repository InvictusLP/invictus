import { rm } from 'node:fs/promises';

// Remove only generated output so obsolete hashed assets never enter a deployment.
await rm(new URL('../out/', import.meta.url), { recursive: true, force: true });
