import {
  type Abi,
  type AbiEvent,
  type AbiParameter,
  decodeEventLog,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  toEventSelector,
} from 'viem';
import { z } from 'zod';

// Uniswap events carry a few static words; this bound is for a hostile node, not for a real log.
const MAX_LOG_DATA_BYTES = 65_536;

const rawLogSchema = z.object({
  topics: z
    .array(z.string().regex(/^0x[0-9a-fA-F]{64}$/))
    .min(1)
    .max(4),
  data: z
    .string()
    .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
    .max(2 + 2 * MAX_LOG_DATA_BYTES),
});

export type DecodeErrorReason = 'invalid-log' | 'unknown-event' | 'malformed-data';
export type DecodeError = Readonly<{ reason: DecodeErrorReason; message: string }>;
export type DecodeResult =
  | Readonly<{ ok: true; eventName: string; args: Readonly<Record<string, unknown>> }>
  | Readonly<{ ok: false; error: DecodeError }>;

const failure = (reason: DecodeErrorReason, message: string): DecodeResult => ({
  ok: false,
  error: { reason, message },
});

/** A type the log holds only as a hash. */
const isDynamic = (input: AbiParameter): boolean =>
  input.type === 'string' || input.type === 'bytes' || input.type.endsWith(']') || input.type.startsWith('tuple');

const isUnindexed = (input: AbiParameter): boolean => !('indexed' in input && input.indexed);

/**
 * A strict decoder for the events of one ABI. A log decodes completely or not at all: an unknown topic0, a malformed
 * log, a topic count or data that does not fit the event, or topics or data that are not the canonical encoding of
 * what they decode to gives a `DecodeError` with its reason. Nothing is guessed and nothing throws on chain data.
 */
export function createEvmDecoder(abi: Abi): (log: { topics: readonly string[]; data: string }) => DecodeResult {
  const events = new Map<string, AbiEvent>();
  for (const item of abi) {
    if (item.type !== 'event') continue;
    if (item.anonymous) throw new TypeError(`Unsupported event ${item.name}`);
    // The selector is the types' alone. A parameter an ABI leaves unnamed (Uniswap v2's `PairCreated` has one) is named
    // by its position, so every argument has a key; the strict checks below are the same for it.
    const named = {
      ...item,
      inputs: item.inputs.map((input, i) => (input.name ? input : { ...input, name: `unnamed${i}` })),
    };
    events.set(toEventSelector(item), named);
  }

  return (log) => {
    const parsed = rawLogSchema.safeParse(log);
    if (!parsed.success) return failure('invalid-log', 'Log topics or data are malformed');
    const { topics, data } = parsed.data;
    const event = events.get((topics[0] as string).toLowerCase());
    if (!event) return failure('unknown-event', `No event of this ABI has topic0 ${topics[0]}`);
    try {
      const decoded = decodeEventLog({
        abi: [event],
        topics: topics as [Hex, ...Hex[]],
        data: data as Hex,
        strict: true,
      });
      const args = (decoded.args ?? {}) as Record<string, unknown>;
      const unindexed = event.inputs.filter(isUnindexed);
      const canonical = encodeAbiParameters(
        unindexed,
        unindexed.map((input) => args[input.name as string]),
      );
      if (canonical !== data.toLowerCase()) return failure('malformed-data', `Data of ${event.name} is not canonical`);
      // An indexed string, bytes, array or tuple is in the log as the hash of its value, and that hash is what viem hands
      // back; encoding it again would hash it twice. Its topic is left open (null) and is the one that was decoded.
      const indexed = Object.fromEntries(
        event.inputs
          .filter((input) => !isUnindexed(input))
          .map((input) => [input.name, isDynamic(input) ? null : args[input.name as string]]),
      );
      const canonicalTopics = encodeEventTopics({ abi: [event], eventName: event.name, args: indexed });
      const given = topics.map((topic) => topic.toLowerCase());
      if (
        canonicalTopics.length !== given.length ||
        canonicalTopics.some((topic, i) => topic !== null && topic !== given[i])
      )
        return failure('malformed-data', `Topics of ${event.name} are not canonical`);
      return { ok: true, eventName: event.name, args };
    } catch {
      return failure('malformed-data', `Topics or data do not fit ${event.name}`);
    }
  };
}
