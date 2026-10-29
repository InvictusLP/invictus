import type { ImageProps } from 'next/image';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cspOf } from '../../../scripts/shells.mjs';
import { Logo } from './logo';

// Match next.config.ts: static exports serve images without Next's optimization endpoint.
vi.mock('next/image', async (importOriginal) => {
  const { default: Image } = await importOriginal<typeof import('next/image')>();
  return { default: (props: ImageProps) => <Image {...props} unoptimized /> };
});

afterEach(() => vi.unstubAllEnvs());

const render = (src: string | null) => renderToStaticMarkup(<Logo name="USDC" src={src} />);

describe('logos follow the image policy', () => {
  it.each([undefined, 'https://cdn.example.com'])('keeps local logos with CDN %s', (origin) => {
    vi.stubEnv('NEXT_PUBLIC_LOGO_ORIGIN', origin);
    expect(render('/images/tokens/usdc.webp')).toContain('src="/images/tokens/usdc.webp"');
  });

  it('renders logos from the configured CDN and the site', () => {
    vi.stubEnv('NEXT_PUBLIC_LOGO_ORIGIN', ' https://cdn.example.com/ ');
    vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', 'https://app.example.com');
    const policy = cspOf([], { NEXT_PUBLIC_LOGO_ORIGIN: process.env.NEXT_PUBLIC_LOGO_ORIGIN });
    expect(policy).toContain("img-src 'self' data: blob: https://cdn.example.com;");
    for (const src of ['https://cdn.example.com/usdc.webp', 'https://app.example.com/usdc.webp'])
      expect(render(src)).toContain(`src="${src}"`);
  });

  it.each([undefined, '', 'https://', 'http://cdn.example.com', 'https://cdn.example.com/path'])(
    'uses the fallback for external logos when the CDN is %s',
    (origin) => {
      vi.stubEnv('NEXT_PUBLIC_LOGO_ORIGIN', origin);
      vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', undefined);
      const policy = cspOf([], { NEXT_PUBLIC_LOGO_ORIGIN: origin });
      expect(policy).toContain("img-src 'self' data: blob:;");
      const html = render('https://cdn.example.com/usdc.webp');
      expect(html).not.toContain('<img');
      expect(html).toContain('inset-ring-line');
      expect(html).toContain('>U</span>');
    },
  );

  it.each([
    null,
    'https://other.example.com/usdc.webp',
    'https://cdn.example.com.evil.test/usdc.webp',
    'https://cdn.example.com:444/usdc.webp',
    'https://cdn.example.com@evil.test/usdc.webp',
    'https://user:pass@cdn.example.com/usdc.webp',
    'http://cdn.example.com/usdc.webp',
    '//evil.test/usdc.webp',
    '/\\evil.test/usdc.webp',
    '/a/..//evil.test/usdc.webp',
    'javascript:alert(1)',
    'https://',
  ])('does not emit an image for %s', (src) => {
    vi.stubEnv('NEXT_PUBLIC_LOGO_ORIGIN', 'https://cdn.example.com');
    vi.stubEnv('NEXT_PUBLIC_SITE_ORIGIN', 'https://app.example.com');
    expect(render(src)).not.toContain('<img');
    expect(render(src)).toContain('>U</span>');
  });
});
