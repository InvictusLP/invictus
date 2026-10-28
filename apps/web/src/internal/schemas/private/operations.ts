// Operations as the contract reads them (`@invictus/contracts`): `GET /v1/operations` and `GET /v1/operations/{id}`.
// The client only shows what the API says of an operation; it never marks one confirmed by a timer or by itself.
//
// INTERIM: `POST /v1/operations` still takes the web's own request below. The contract's request is one shape per
// kind, answered by a review the user confirms and then signs (`operationRequestSchema`, `confirmRequestSchema`);
// the web moves to it with the signing flow. Until then the mock answers this request with a contract operation.
import { OPERATION_KINDS, type Operation, subjectSchema } from '@invictus/contracts';
import { z } from 'zod';

export {
  FINAL_STATUSES,
  isFinal,
  OPERATION_KINDS,
  type Operation,
  type OperationKind,
  type OperationStatus,
  operationListQuerySchema,
  operationPageSchema,
  operationSchema,
} from '@invictus/contracts';

export type OperationStep = Operation['steps'][number]['step'];
export type Subject = z.infer<typeof subjectSchema>;

/** A subject as one line of text, `type:id`: how the list is filtered and how a button finds its operation. */
export const subjectKey = (subject: Subject) => `${subject.type}:${subject.id}`;

/** INTERIM: what the web sends to `POST /v1/operations` until it sends the contract's request (see above). */
export const draftOperationRequestSchema = /* @__PURE__ */ z.object({
  kind: z.enum(OPERATION_KINDS),
  /**
   * What it acts on; up to 100, as the largest batch a page offers. An operation names at most 8 (contract), so a
   * larger batch is named by its first 8 there: an open question for the contract (a batch's subjects).
   */
  subjects: z.array(subjectSchema).min(1).max(100),
  /** The chain it is sent on (CAIP-2), or null when its subjects span several. */
  chain: z.string().min(3).max(64).nullable(),
  /** What the user confirmed, in words; the contract has the server compose it from the decoded review. */
  summary: z.string().min(1).max(200),
  /** A limit order's side and price, as the contract's limit-order request carries them. */
  order: z
    .object({
      side: z.enum(['buy', 'sell']),
      atUsd: z.string().regex(/^\d+(\.\d+)?$/),
      inputBasis: z.enum(['price', 'market-cap']),
    })
    .optional(),
});

export type DraftOperationRequest = z.infer<typeof draftOperationRequestSchema>;
