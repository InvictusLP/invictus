import { ChainError } from '../errors.ts';
import type { CallRequest, Transport } from '../transport/index.ts';

/** `confirmed` is the live head; `finalized` is the slot no fork can undo. */
export type Commitment = 'confirmed' | 'finalized';

/** The highest slot at `commitment`: one `getSlot`, polled no faster than the 400 ms slot time. */
export function readSlot(
  transport: Transport,
  channel: CallRequest['channel'],
  commitment: Commitment,
): Promise<number> {
  return transport
    .call({
      channel,
      methodClass: 'head',
      method: 'getSlot',
      params: [{ commitment }],
      validate: (a) => slotOf(a),
    })
    .then(slotOf);
}

function slotOf(answer: unknown): number {
  if (typeof answer !== 'number' || !Number.isSafeInteger(answer) || answer < 0)
    throw new ChainError('invalid', 'slot: not a slot number');
  return answer;
}
