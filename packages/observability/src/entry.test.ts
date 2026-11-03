import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('telemetry entry point under ES modules', () => {
  it('makes a server span for a request and joins its log line to it, and makes none for a health check', () => {
    const out = execFileSync(process.execPath, ['--import', './tests/fixtures/start.ts', './tests/fixtures/app.ts'], {
      encoding: 'utf8',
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
  });
});
