import { describe, expect, it } from 'vitest';
import { baseShadowAck, baseShadowCandidate, baseShadowPacket } from './base-shadow.ts';

const hash = `0x${'1'.repeat(64)}`;
const address = `0x${'2'.repeat(40)}`;
const log = {
  blockNumber: '0x2',
  blockHash: hash,
  transactionHash: hash,
  transactionIndex: '0x0',
  logIndex: '0x0',
  address,
  topics: [hash],
  data: '0x',
};

describe('Base shadow packet wire contract', () => {
  it('admits version 1 and refuses provider-only or removed candidate fields', () => {
    const packet = {
      version: 1,
      from: 2,
      to: 2,
      parentHash: hash,
      address,
      topic0: hash,
      blocks: [{ anchor: { number: 2, hash, parentHash: hash }, block: {}, receipts: [] }],
      candidates: [log],
    };
    expect(baseShadowPacket.parse(packet)).toEqual(packet);
    expect(baseShadowPacket.safeParse({ ...packet, version: 2 }).success).toBe(false);
    expect(baseShadowPacket.safeParse({ ...packet, blocks: [] }).success).toBe(false);
    expect(baseShadowCandidate.safeParse({ ...log, blockTimestamp: '0x1' }).success).toBe(false);
    expect(baseShadowCandidate.safeParse({ ...log, removed: true }).success).toBe(false);
  });

  it('checks acknowledgements before handing the verified tip back', () => {
    const ack = { version: 1, block: 2, hash, matched: 0 };
    expect(baseShadowAck.parse(ack)).toEqual(ack);
    expect(baseShadowAck.safeParse({ ...ack, matched: -1 }).success).toBe(false);
    expect(baseShadowAck.safeParse({ ...ack, unknown: false }).success).toBe(false);
  });
});
