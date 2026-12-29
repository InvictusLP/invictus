'use client';

import './globals.css';
import RootError from './error';

// A layout failure replaces the document itself.
export default function GlobalError(props: Parameters<typeof RootError>[0]) {
  return (
    <html lang="en">
      <body>
        <RootError {...props} />
      </body>
    </html>
  );
}
