import { useEffect, useLayoutEffect, useRef } from 'react';

/** Gives the focus back to the control that opened a dialog once it closes, for a dialog with no trigger of its own. */
export function useReturnFocus(open: boolean) {
  const opener = useRef<Element | null>(null);
  // Read before the dialog moves the focus into itself, which it does in an effect after this one.
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);
  useEffect(() => {
    if (open || !(opener.current instanceof HTMLElement)) return;
    opener.current.focus();
    opener.current = null;
  }, [open]);
}
