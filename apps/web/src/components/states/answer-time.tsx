'use client';

import { createContext, useContext } from 'react';

// The time of the answer the figures on screen came in, in Unix seconds. It is passed down beside the rows and not in
// them: a row whose pool did not change between two answers is then the same object, and is not drawn again.
const Context = createContext(0);

export const AnswerTime = Context;
export const useAnswerTime = () => useContext(Context);
