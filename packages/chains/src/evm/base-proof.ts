import { z } from 'zod';
import { ChainError } from '../errors.ts';
import { base } from '../registry/base.ts';
import type { CallRequest, Transport } from '../transport/index.ts';
import { readHeaderAt } from './head.ts';
import { createHeaderRing, type Header } from './headers.ts';
import { parseQuantity } from './quantity.ts';

const hash = z.string().regex(/^0x[0-9a-f]{64}$/i);
const transaction = z.looseObject({
  hash,
  blockHash: hash,
  blockNumber: z.string(),
  transactionIndex: z.string(),
});
const body = z.looseObject({
  hash,
  number: z.string(),
  parentHash: hash,
  transactionsRoot: hash,
  receiptsRoot: hash,
  transactions: z.array(transaction),
});
const receipts = z.array(
  z.looseObject({
    transactionHash: hash,
    blockHash: hash,
    blockNumber: z.string(),
    transactionIndex: z.string(),
    logs: z.array(z.unknown()),
  }),
);

export type BaseProofInput = Readonly<{
  anchor: Pick<Header, 'number' | 'hash' | 'parentHash'>;
  block: z.infer<typeof body>;
  receipts: z.infer<typeof receipts>;
}>;

const sameHash = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function matchesPosition(
  row: { blockHash: string; blockNumber: string; transactionIndex: string },
  anchor: Header,
  index: number,
): boolean {
  return (
    sameHash(row.blockHash, anchor.hash) &&
    parseQuantity(row.blockNumber, 'proof block number') === anchor.number &&
    parseQuantity(row.transactionIndex, 'proof transaction index') === index
  );
}

/**
 * Read raw consensus inputs for the Base verifier. The caller selects transports from independently
 * operated sources. The witness anchors the requested height. Full body and receipt reads stay on
 * the guarded transport and target that hash. Shape and positional checks allow endpoint failover.
 * Receipt and transaction commitments still have to be verified before using any of these inputs.
 */
export async function readBaseProofInput(
  witness: Transport,
  reader: Transport,
  channel: Exclude<CallRequest['channel'], 'send'>,
  blockNumber: number,
): Promise<BaseProofInput> {
  if (witness === reader || witness.spec.id !== base.id || reader.spec.id !== base.id)
    throw new ChainError('request', 'Base proof requires separate Base transports');
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0)
    throw new ChainError('request', 'Base proof height must be a non-negative safe integer');

  const anchor = await readHeaderAt(witness, channel, blockNumber, createHeaderRing(1));
  const block = (await reader.call({
    channel,
    methodClass: 'logs',
    method: 'eth_getBlockByHash',
    params: [anchor.hash, true],
    validate(answer) {
      const decoded = body.safeParse(answer);
      if (
        !decoded.success ||
        !sameHash(decoded.data.hash, anchor.hash) ||
        !sameHash(decoded.data.parentHash, anchor.parentHash) ||
        parseQuantity(decoded.data.number, 'proof block number') !== anchor.number ||
        !decoded.data.transactions.every((tx, index) => matchesPosition(tx, anchor, index))
      )
        throw new ChainError(
          'invalid',
          'Base proof block does not match the anchored height and transaction positions',
        );
    },
  })) as BaseProofInput['block'];

  const proofReceipts = (await reader.call({
    channel,
    methodClass: 'logs',
    method: 'eth_getBlockReceipts',
    params: [anchor.hash],
    validate(answer) {
      const decoded = receipts.safeParse(answer);
      if (
        !decoded.success ||
        decoded.data.length !== block.transactions.length ||
        !decoded.data.every(
          (receipt, index) =>
            matchesPosition(receipt, anchor, index) &&
            sameHash(receipt.transactionHash, block.transactions[index]?.hash ?? ''),
        )
      )
        throw new ChainError('invalid', 'Base proof receipts do not cover every transaction in order');
    },
  })) as BaseProofInput['receipts'];

  return {
    anchor: { number: anchor.number, hash: anchor.hash, parentHash: anchor.parentHash },
    block,
    receipts: proofReceipts,
  };
}
