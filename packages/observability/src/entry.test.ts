import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// A fresh Node process loads the SDK, the instrumentations and the loader hook: seconds on a loaded CI runner. The child
// is killed at 25 s, inside the test's 30 s, so a hang fails on the child, not on the runner.
const CHILD_TIMEOUT_MS = 25_000;
const TEST_TIMEOUT_MS = 30_000;

describe('telemetry entry point under ES modules', () => {
  it(
    'makes a server span for a request and joins its log line to it, and makes none for a health check',
    () => {
      const out = execFileSync(process.execPath, ['--import', './tests/fixtures/start.ts', './tests/fixtures/app.ts'], {
        encoding: 'utf8',
        timeout: CHILD_TIMEOUT_MS,
      });
      const { spans, lines } = JSON.parse(out.trim().split('\n').at(-1) as string) as {
        spans: { kind: number; traceId: string; path?: string }[];
        lines: { trace_id?: string }[];
      };
      const SERVER = 1;
      const server = spans.filter((s) => s.kind === SERVER);
      expect(server.map((s) => s.path)).toEqual(['/pools']);
      expect(lines).toHaveLength(1);
      expect(lines[0]?.trace_id).toBe(server[0]?.traceId);
    },
    TEST_TIMEOUT_MS,
  );
});
