import type { MetadataRoute } from 'next';

// Nothing is indexed until the public launch (docs/launch-checklist.md).
export const dynamic = 'force-static';
export default function robots(): MetadataRoute.Robots {
  return {
    rules:
      process.env.NEXT_PUBLIC_NOINDEX === 'true' ? { userAgent: '*', disallow: '/' } : { userAgent: '*', allow: '/' },
  };
}
