import type { Header, RawLog } from '@invictus/chains';

/**
 * Verify each repair block against fresh live headers, with the committed tip checked before and after the reads.
 * O(L + B) work for L logs in B blocks; at most `concurrency` header reads in flight. Keep the verified times outside
 * the live ring: an old audit range can evict them before decoding.
 */
export async function repairTimes(input: {
  logs: readonly RawLog[];
  range: Readonly<{ from: number; to: number }>;
  checkpoint: Readonly<{ number: number; hash: string }>;
  header: (number: number) => Promise<Header>;
  concurrency: number;
}): Promise<ReadonlyMap<number, number>> {
  const { logs, range, checkpoint, header, concurrency } = input;
  const checkTip = async () => {
    const tip = await header(checkpoint.number);
    if (tip.hash.toLowerCase() !== checkpoint.hash.toLowerCase())
      throw new Error('the live chain no longer matches the audit checkpoint');
  };
  const blocks = new Map<number, string>();
  for (const log of logs) {
    const block = Number(BigInt(log.blockNumber));
    if (!Number.isSafeInteger(block) || block < range.from || block > range.to || block > checkpoint.number)
      throw new Error('repair log is outside the committed audit range');
    const hash = log.blockHash.toLowerCase();
    const previous = blocks.get(block);
    if (previous !== undefined && previous !== hash) throw new Error('repair logs disagree on their block hash');
    blocks.set(block, hash);
  }
  await checkTip();
  const times = new Map<number, number>();
  const entries = [...blocks];
  for (let i = 0; i < entries.length; i += concurrency) {
    await Promise.all(
      entries.slice(i, i + concurrency).map(async ([block, hash]) => {
        const live = await header(block);
        if (live.number !== block || live.hash.toLowerCase() !== hash)
          throw new Error('repair log does not match the live chain');
        times.set(block, live.timestamp * 1000);
      }),
    );
  }
  await checkTip();
  return times;
}
