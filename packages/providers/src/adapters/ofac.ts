import { base58 } from '@scure/base';
import { parse } from 'csv-parse/sync';
import { GuardedFetchError } from '../http/guarded-fetch.ts';
import type { Deps } from './call.ts';

/** OFAC's Specially Designated Nationals list, as one CSV a day, and the remarks that overflow its last field. */
export const SDN_URL = 'https://www.treasury.gov/ofac/downloads/sdn.csv';
export const SDN_COMMENTS_URL = 'https://www.treasury.gov/ofac/downloads/sdn_comments.csv';
/** The file is about 6 MB; the cap leaves room to grow and no more. */
const MAX_BYTES = 32 * 2 ** 20;

/** A digital-currency address on the list: the bytes as the database holds them, and the entry that names it. */
export type SanctionedAddress = Readonly<{ vm: 'evm' | 'svm'; address: Buffer; entry: string }>;

const ADDRESS = /Digital Currency Address - ([A-Z0-9]*) ([^\s;]*)/g;
const EVM = /^0x[0-9a-fA-F]{40}$/;

/**
 * An address as the database holds it: an EVM address is 20 bytes, a Solana account base58 text of 32 bytes. Other
 * chains' addresses (Bitcoin, Tron) are no wallet INVICTUS links. Recognizable malformed EVM or Solana candidates
 * throw so a damaged supported address cannot silently disappear from the list.
 */
const asAddress = (text: string, chain: string): Pick<SanctionedAddress, 'vm' | 'address'> | undefined => {
  if (EVM.test(text)) return { vm: 'evm', address: Buffer.from(text.slice(2), 'hex') };
  if (/^0x/i.test(text) || ['ETH', 'ETC', 'BSC', 'MATIC', 'AVAX'].includes(chain)) {
    throw new SyntaxError('malformed EVM address');
  }
  let bytes: Uint8Array;
  try {
    bytes = base58.decode(text);
  } catch {
    if (chain === 'SOL') throw new SyntaxError('malformed Solana address');
    return undefined;
  }
  if (chain === 'SOL' && bytes.length !== 32) throw new SyntaxError('malformed Solana address');
  return bytes.length === 32 ? { vm: 'svm', address: Buffer.from(bytes) } : undefined;
};

/** The Ctrl-Z both files end with. */
const END_OF_FILE = String.fromCharCode(26);

/** The fields of a record of the list: number, name, type, program, title, call sign, vessel type, tonnage, GRT, flag, owner, remarks. */
const FIELDS = 12;

/**
 * The records of one of the files, read strictly by `csv-parse`: a quote opened or closed in the wrong place, a field
 * left open and a record of another width than `width` all throw. The file must end with its end-of-file mark: a text
 * without it was cut off.
 */
function recordsOf(text: string, width: number): string[][] {
  const body = text.trimEnd();
  if (!body.endsWith(END_OF_FILE)) throw new SyntaxError('the end-of-file mark is missing');
  const records: string[][] = parse(body.slice(0, -1), { skip_empty_lines: true, relax_column_count: false });
  for (const record of records)
    if (record.length !== width) throw new SyntaxError(`a record has ${record.length} fields, not ${width}`);
  return records;
}

/**
 * The EVM and Solana addresses in the remarks of the list's records, once each; an entry is `SDN <number>`. The remarks
 * of an entry are its last field of `sdn.csv` followed by its rows of `sdn_comments.csv`, which hold what overflowed.
 * A text that is not the whole of either file, or repeats a main-list ID, throws.
 * Total remark text joined and searched is O(csv.length + comments.length): each overflow is used at most once.
 */
export function sanctionedAddresses(csv: string, comments: string): SanctionedAddress[] {
  const overflow = new Map<string, string[]>();
  for (const [id = '', text = ''] of recordsOf(comments, 2)) {
    const fragments = overflow.get(id);
    if (fragments === undefined) overflow.set(id, [text]);
    else fragments.push(text);
  }
  const seen = new Set<string>();
  const found = new Map<string, SanctionedAddress>();
  for (const record of recordsOf(csv, FIELDS)) {
    const id = record[0] as string;
    if (seen.has(id)) throw new SyntaxError('duplicate SDN ID');
    seen.add(id);
    const remarks = `${record[11] ?? ''}${overflow.get(id)?.join('') ?? ''}`;
    if (!remarks.includes('Digital Currency Address')) continue;
    for (const match of remarks.matchAll(ADDRESS)) {
      const address = asAddress((match[2] as string).replace(/[.,]+$/, ''), match[1] as string);
      if (address === undefined) continue;
      found.set(`${address.vm}:${address.address.toString('hex')}`, { ...address, entry: `SDN ${id}` });
    }
  }
  return [...found.values()];
}

/** One of the files as text, or why it could not be read. */
async function fetched(
  deps: Pick<Deps, 'fetch'>,
  url: string,
): Promise<{ text: string; publication: string | undefined } | { unavailable: string }> {
  let result: Awaited<ReturnType<Deps['fetch']>>;
  try {
    result = await deps.fetch(url, {
      contentTypes: ['text/csv', 'application/octet-stream', 'text/xml'],
      maxBytes: MAX_BYTES,
    });
  } catch (error) {
    if (error instanceof GuardedFetchError) return { unavailable: `refused: ${error.code}` };
    throw error;
  }
  return result.status === 200
    ? { text: new TextDecoder().decode(result.body), publication: result.lastModified }
    : { unavailable: `status ${result.status}` };
}

/** The addresses on the list today, or why they could not be read; never a partial list taken for the whole. */
export const ofacAddresses = async (
  deps: Pick<Deps, 'fetch'>,
): Promise<{ addresses: SanctionedAddress[] } | { unavailable: string }> => {
  const list = await fetched(deps, SDN_URL);
  if ('unavailable' in list) return list;
  const comments = await fetched(deps, SDN_COMMENTS_URL);
  if ('unavailable' in comments) return comments;
  // OFAC stamps all exports of a publication with the same Last-Modified time. A missing or
  // mismatched stamp cannot establish a complete join; leave the stored list for a later job retry.
  const publicationTime = Date.parse(list.publication ?? '');
  if (
    !Number.isFinite(publicationTime) ||
    new Date(publicationTime).toUTCString() !== list.publication ||
    list.publication !== comments.publication
  )
    return { unavailable: 'the files have missing or mismatched publication times' };
  let addresses: SanctionedAddress[];
  try {
    addresses = sanctionedAddresses(list.text, comments.text);
  } catch {
    return { unavailable: 'the list is malformed or incomplete' };
  }
  return addresses.length === 0 ? { unavailable: 'the list holds no address' } : { addresses };
};
