import { useEffect, useState } from 'react';

/**
 * The time now in whole seconds, moving on by itself, for the age of a reading. It is the device's clock, held to be no
 * earlier than `known`, the latest time the server gave: an answer's own time stands still while its reading ages.
 */
export function useNow(known = 0) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(now, known);
}
