'use client';

import { createContext, type ReactNode, useContext } from 'react';

const InsideFrame = createContext(false);
export const useInsideFrame = () => useContext(InsideFrame);
export function FrameScope({ children }: { children: ReactNode }) {
  return <InsideFrame.Provider value>{children}</InsideFrame.Provider>;
}
