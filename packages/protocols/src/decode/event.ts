/** Why a Solana program event was refused: another event, a length or a byte the layout does not have. */
export type EventDecodeError = Readonly<{ reason: 'unknown-event' | 'malformed-data'; message: string }>;

export type EventDecodeResult<T> = Readonly<{ ok: true; event: T }> | Readonly<{ ok: false; error: EventDecodeError }>;

export const eventFailure = (reason: EventDecodeError['reason'], message: string): EventDecodeResult<never> => ({
  ok: false,
  error: { reason, message },
});

/**
 * Checks an Anchor event's discriminator and exact length before any field is read; an event that fails either is
 * refused whole, never read in part.
 */
export function checkEvent(
  data: Uint8Array,
  discriminator: Uint8Array,
  name: string,
  size: number,
): EventDecodeError | undefined {
  if (data.length < 8 || discriminator.some((byte, i) => data[i] !== byte)) {
    return { reason: 'unknown-event', message: `not a ${name}` };
  }
  if (data.length !== size)
    return { reason: 'malformed-data', message: `${name} is ${size} bytes, got ${data.length}` };
  return undefined;
}

/** A boolean is one byte, 0 or 1; any other byte is not the encoding the program writes. */
export const readBool = (byte: number): boolean | undefined => (byte === 0 ? false : byte === 1 ? true : undefined);
