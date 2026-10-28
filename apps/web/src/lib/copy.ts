import { notices } from '@/components/ui/toast';

/**
 * Puts text on the clipboard and says so, or says that the browser refused. `what` names the kind of text for the
 * toast: an address, or the id of a pool that has no address. True when it was copied.
 */
export const copyText = async (text: string, what: 'Address' | 'Pool ID' | 'Link' = 'Address') => {
  try {
    await navigator.clipboard.writeText(text);
    notices.copied(what);
    return true;
  } catch {
    notices.copyFailed();
    return false;
  }
};
