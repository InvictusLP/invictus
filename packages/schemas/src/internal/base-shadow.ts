import { z } from 'zod';
import { count } from '../common.ts';

const hash = z.string().regex(/^0x[0-9a-f]{64}$/i);
const address = z.string().regex(/^0x[0-9a-f]{40}$/i);
const quantity = z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]*)$/i);

// RPC-only metadata is projected out before constructing this packet.
export const baseShadowCandidate = z.strictObject({
  blockNumber: quantity,
  blockHash: hash,
  transactionHash: hash,
  transactionIndex: quantity,
  logIndex: quantity,
  address,
  topics: z.array(hash).max(4),
  data: z.string().regex(/^0x(?:[0-9a-f]{2})*$/i),
  removed: z.literal(false).optional(),
});

/** The bounded subprocess packet. Rust decodes the raw consensus body and receipts. */
export const baseShadowPacket = z.strictObject({
  version: z.literal(1),
  from: count,
  to: count,
  parentHash: hash,
  address,
  topic0: hash,
  blocks: z
    .array(
      z.strictObject({
        anchor: z.strictObject({ number: count, hash, parentHash: hash }),
        block: z.record(z.string(), z.unknown()),
        receipts: z.array(z.record(z.string(), z.unknown())),
      }),
    )
    .min(1),
  candidates: z.array(baseShadowCandidate),
});

export const baseShadowAck = z.strictObject({
  version: z.literal(1),
  block: count,
  hash,
  matched: count,
});
