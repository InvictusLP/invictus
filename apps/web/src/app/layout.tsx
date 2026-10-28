import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { demoAvailable } from '@/lib/env';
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

export const metadata: Metadata = {
  title: { default: 'Invictus', template: '%s | Invictus' },
  description: 'Invictus: discover liquidity pools, swap, and create and manage liquidity positions.',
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
