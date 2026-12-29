'use client';

import dynamic from 'next/dynamic';

// Next includes the root not-found boundary on legal and welcome pages too. Only a missing page needs this frame.
export const MissingPageFrame = dynamic(() => import('./frame').then((m) => m.AppFrame));
