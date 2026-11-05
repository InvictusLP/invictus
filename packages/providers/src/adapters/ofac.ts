import { fromBase58 } from '@invictus/core';
import { GuardedFetchError } from '../http/guarded-fetch.ts';
import type { Deps } from './call.ts';

/** OFAC's Specially Designated Nationals list, as one CSV a day. */
export const SDN_URL = 'https://www.treasury.gov/ofac/downloads/sdn.csv';
/** The file is about 6 MB; the cap leaves room to grow and no more. */
const MAX_BYTES = 32 * 2 ** 20;

/** A digital-currency address on the list: the bytes as the database holds them, and the entry that names it. */
export type SanctionedAddress = Readonly<{ vm: 'evm' | 'svm'; address: Buffer; entry: string }>;

/**
 * The fields of every record of a CSV text. Quoted fields may hold commas, quotes (doubled) and line breaks.
 * Linear in the text.
 */
export function* csvRecords(text: string): Generator<string[]> {
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') (field += '"'), i++;
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') record.push(field), (field = '');
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      field = '';
      if (record.length > 1 || record[0] !== '') yield record;
      record = [];
    } else field += char;
  }
  if (field !== '' || record.length > 0) yield [...record, field];
}

const ADDRESS = /Digital Currency Address - [A-Z0-9]* ([^\s;]+)/g;
const EVM = /^0x[0-9a-fA-F]{40}$/;

/**
 * An address as the database holds it: an EVM address is 20 bytes, a Solana account base58 text of 32 bytes. Other
 * chains' addresses (Bitcoin, Tron) are no wallet INVICTUS links, and text that is neither is dropped.
 */
const asAddress = (text: string): Pick<SanctionedAddress, 'vm' | 'address'> | undefined => {
  if (EVM.test(text)) return { vm: 'evm', address: Buffer.from(text.slice(2), 'hex') };
  const bytes = fromBase58(text);
  return bytes?.length === 32 ? { vm: 'svm', address: Buffer.from(bytes) } : undefined;
};

/** The EVM and Solana addresses in the remarks of the list's records, once each; an entry is `SDN <number>`. */
export function sanctionedAddresses(csv: string): SanctionedAddress[] {
  const found = new Map<string, SanctionedAddress>();
  for (const record of csvRecords(csv)) {
    const remarks = record[11] ?? '';
    if (!remarks.includes('Digital Currency Address')) continue;
    for (const match of remarks.matchAll(ADDRESS)) {
      const address = asAddress((match[1] as string).replace(/[.,]+$/, ''));
      if (address === undefined) continue;
      found.set(`${address.vm}:${address.address.toString('hex')}`, { ...address, entry: `SDN ${record[0]}` });
    }
  }
  return [...found.values()];
}

/** The addresses on the list today, or why they could not be read; never a partial list taken for the whole. */
export const ofacAddresses = async (
  deps: Pick<Deps, 'fetch'>,
): Promise<{ addresses: SanctionedAddress[] } | { unavailable: string }> => {
  let result: Awaited<ReturnType<Deps['fetch']>>;
  try {
    result = await deps.fetch(SDN_URL, { contentTypes: ['text/csv', 'application/octet-stream'], maxBytes: MAX_BYTES });
  } catch (error) {
    if (error instanceof GuardedFetchError) return { unavailable: `refused: ${error.code}` };
    throw error;
  }
  if (result.status !== 200) return { unavailable: `status ${result.status}` };
  const addresses = sanctionedAddresses(new TextDecoder().decode(result.body));
  return addresses.length === 0 ? { unavailable: 'the list holds no address' } : { addresses };
};
