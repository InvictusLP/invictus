// Operations as the contract defines them (`@invictus/contracts`): one request shape per kind, sent to
// `POST /v1/operations`, and the operation the API answers and reports. The client only shows what the API says of an
// operation; it never marks one confirmed by a timer or by itself.
import type { Operation, OperationRequest, subjectSchema } from '@invictus/contracts';
import type { z } from 'zod';
import { poolKeyOf } from '@/lib/pool-key';

export {
  FINAL_STATUSES,
  isFinal,
  OPERATION_KINDS,
  type Operation,
  type OperationKind,
  type OperationRequest,
  type OperationStatus,
  operationListQuerySchema,
  operationPageSchema,
  operationRequestSchema,
  operationSchema,
} from '@invictus/contracts';

export type OperationStep = Operation['steps'][number]['step'];
export type Subject = z.infer<typeof subjectSchema>;

/** A subject as one line of text, `type:id`: how the list is filtered and how a button finds its operation. */
export const subjectKey = (subject: Subject) => `${subject.type}:${subject.id}`;

const wallet = (id: string): Subject => ({ type: 'wallet', id });
const position = (id: string): Subject => ({ type: 'position', id });

/**
 * What a request acts on, as the operation will name it: its pool, positions, wallets or the order it cancels. The
 * client tracks an operation by these until the API answers it, so a button turns while its own operation goes.
 */
export const subjectsOf = (request: OperationRequest): Subject[] => {
  switch (request.kind) {
    case 'zap':
    case 'create-position':
    case 'swap':
    case 'limit-order':
      return [{ type: 'pool', id: poolKeyOf(request.pool) }, wallet(request.wallet)];
    case 'add':
    case 'remove':
    case 'rebalance':
      return [position(request.positionId)];
    case 'close':
      return request.positionIds.map(position);
    case 'claim-fees':
      return 'positionIds' in request.target
        ? request.target.positionIds.map(position)
        : [{ type: 'account', id: 'all-positions' }];
    case 'cancel-order':
      return [{ type: 'operation', id: request.operationId }];
    case 'create-pool':
    case 'send':
    case 'bridge':
    case 'revoke':
      return [wallet(request.wallet)];
    case 'transfer':
      return [wallet(request.fromWallet), wallet(request.toWallet)];
    case 'distribute':
      return [wallet(request.fromWallet), ...request.toWallets.map(wallet)];
    case 'consolidate':
      return [...request.wallets.map(wallet), wallet(request.toWallet)];
  }
};
