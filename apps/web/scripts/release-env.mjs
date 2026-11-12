import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';

/** Load local build settings without replacing explicitly supplied environment values. */
export function loadReleaseEnv() {
  try {
    loadEnvFile(fileURLToPath(new URL('../.env.local', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
