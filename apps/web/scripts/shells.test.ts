import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { cspOf, headersOf, inlineScriptHashes, shellFileOf } from './shells.mjs';

const sha = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

describe('the shell of a path', () => {
  it('answers every pool and token path with its one shell, for a page and for a client navigation', () => {
    expect(shellFileOf('/pool/base/uniswap/v3/main/0xabc')).toBe('/pool/index.html');
    expect(shellFileOf('/pool/base/uniswap/v3/main/0xabc/')).toBe('/pool/index.html');
    expect(shellFileOf('/pool/base/uniswap/v3/main/0xabc/index.txt')).toBe('/pool/index.txt');
    expect(shellFileOf('/token/sol/So11111111111111111111111111111111111111112')).toBe('/token/index.html');
  });

  it('leaves the shell itself and every other path as they are', () => {
    for (const path of ['/pool/', '/', '/portfolio/', '/_next/static/x.js', '/poolside'])
      expect(shellFileOf(path)).toBeNull();
  });
});

describe('the headers of a page', () => {
  const html =
    '<html><script src="/_next/a.js"></script><script>self.__next_f.push([1])</script>' +
    '<script id="x" nonce="n">boot()</script><script>self.__next_f.push([1])</script><script></script></html>';

  it('allow exactly its inline scripts by hash, once each, and no external one', () => {
    expect(inlineScriptHashes(html)).toEqual([sha('self.__next_f.push([1])'), sha('boot()')]);
  });

  it('never allow inline or eval scripts, framing, plugins or another base', () => {
    const csp = cspOf(inlineScriptHashes(html));
    const script = csp.split('; ').find((part) => part.startsWith('script-src ')) ?? '';
    expect(script).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
    expect(script).toContain(sha('boot()'));
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
  });

  it('name the API and the logo CDN only when each is an https origin', () => {
    const named = cspOf([], {
      NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com',
      NEXT_PUBLIC_LOGO_ORIGIN: 'https://cdn.example.com',
    });
    expect(named).toMatch(/connect-src [^;]*https:\/\/api\.example\.com wss:\/\/api\.example\.com/);
    expect(named).toMatch(/img-src [^;]*https:\/\/cdn\.example\.com/);
    for (const bad of ['http://cdn.example.com', 'https://cdn.example.com/x', '*', "https://a.com 'unsafe-inline'"]) {
      const csp = cspOf([], { NEXT_PUBLIC_LOGO_ORIGIN: bad, NEXT_PUBLIC_API_ORIGIN: bad });
      expect(csp).not.toContain('example.com/x');
      expect(csp).not.toMatch(/http:\/\/|unsafe-inline'[^;]*a\.com|img-src [^;]*\*/);
    }
  });

  it('send violation reports to the API, and only when the API is named', () => {
    const env = { NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com' };
    expect(cspOf([], env)).toContain('report-uri https://api.example.com/csp-report; report-to csp');
    expect(headersOf([], env)['reporting-endpoints']).toBe('csp="https://api.example.com/csp-report"');
    expect(cspOf([])).not.toContain('report-');
    expect(headersOf([])).not.toHaveProperty('reporting-endpoints');
  });

  it('carry the rest of the security headers', () => {
    const headers = headersOf([]);
    expect(headers['strict-transport-security']).toContain('max-age=63072000');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });
});
