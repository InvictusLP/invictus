import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { demoAvailable, siteOrigin } from '@/lib/env';
import { AppProviders } from '@/providers/app';
import './globals.css';
import './motion.css';

// Fonts are bundled locally, with size-adjusted fallbacks; builds and visitors need no font provider.
const inter = localFont({
  src: './fonts/inter-latin.woff2',
  weight: '100 900',
  variable: '--font-inter',
  display: 'swap',
});
const jetbrainsMono = localFont({
  src: './fonts/jetbrains-mono-latin.woff2',
  weight: '100 800',
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

const DESCRIPTION = 'Invictus: discover liquidity pools, swap, and create and manage liquidity positions.';
/** The one link preview of every page, shares included (owner, 2026-10-28): fixed, so no page renders on a server. */
const PREVIEW = { url: '/android-chrome-512x512.png', width: 512, height: 512, alt: 'Invictus' };

export const metadata: Metadata = {
  ...(siteOrigin ? { metadataBase: siteOrigin } : {}),
  title: { default: 'Invictus', template: '%s | Invictus' },
  description: DESCRIPTION,
  openGraph: { type: 'website', siteName: 'Invictus', title: 'Invictus', description: DESCRIPTION, images: [PREVIEW] },
  twitter: { card: 'summary', title: 'Invictus', description: DESCRIPTION, images: [PREVIEW.url] },
  manifest: '/site.webmanifest',
  icons: {
    icon: [
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon-16x16.png', sizes: '16x16', type: 'image/png' },
    ],
    apple: '/apple-touch-icon.png',
  },
};

export const viewport: Viewport = { colorScheme: 'dark', themeColor: '#0a0b0d' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body>
        <AppProviders demoAvailable={demoAvailable}>{children}</AppProviders>
      </body>
    </html>
  );
}
