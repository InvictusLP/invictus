import type { Subject } from '@invictus/contracts';
import { AppError } from '../../http/problem.ts';

type Condition = Readonly<Record<string, unknown>>;

/** What a kind of rule is about, and the condition fields it needs (no others are accepted). */
type Shape = { readonly subjects: readonly Subject['type'][]; readonly needs: readonly string[] };

const POSITION = ['position'] as const;
const SHAPES: Readonly<Record<string, Shape>> = {
  'out-of-range': { subjects: POSITION, needs: [] },
  'back-in-range': { subjects: POSITION, needs: [] },
  'fees-ready': { subjects: POSITION, needs: [] },
  'closed-elsewhere': { subjects: POSITION, needs: [] },
  'near-edge': { subjects: POSITION, needs: ['thresholdPercent'] },
  'value-moved': { subjects: POSITION, needs: ['thresholdPercent', 'windowSeconds'] },
  'price-level': { subjects: ['token', 'pool'], needs: ['levelUsd', 'direction'] },
  'price-move': { subjects: ['token', 'pool'], needs: ['thresholdPercent', 'windowSeconds'] },
  'pool-metric': { subjects: ['pool'], needs: ['metric', 'thresholdPercent', 'windowSeconds'] },
  'new-pool': { subjects: ['token', 'account'], needs: [] },
  'token-change': { subjects: ['token'], needs: [] },
  transaction: { subjects: ['operation', 'account'], needs: [] },
  'funds-moved': { subjects: ['wallet'], needs: [] },
  'new-login': { subjects: ['account'], needs: [] },
  'key-export': { subjects: ['account'], needs: [] },
  'source-stale': { subjects: ['pool', 'account'], needs: [] },
};

const refuse = (code: string, title: string) => new AppError(400, code, title);

/** The condition a kind needs, exactly: a missing or an extra field is 400. */
export function checkCondition(kind: string, condition: Condition): void {
  const shape = SHAPES[kind];
  if (!shape) throw refuse('invalid_kind', 'Unknown kind of rule');
  const given = Object.keys(condition).filter((key) => condition[key] !== undefined);
  if (given.length !== shape.needs.length || !shape.needs.every((need) => given.includes(need)))
    throw refuse('invalid_condition', `A ${kind} rule needs exactly: ${shape.needs.join(', ') || 'no condition'}`);
}

/** The stored text of a subject, `type:id`, or null for the account itself; a subject the kind is not about is 400. */
export function subjectText(kind: string, subject: Subject | null): string | null {
  const shape = SHAPES[kind];
  if (!shape) throw refuse('invalid_kind', 'Unknown kind of rule');
  const type = subject?.type ?? 'account';
  if (!shape.subjects.includes(type)) throw refuse('invalid_subject', `A ${kind} rule is not about a ${type}`);
  if (type === 'account') return null;
  if (!subject || /\s/.test(subject.id)) throw refuse('invalid_subject', 'The subject id has a space');
  return `${subject.type}:${subject.id}`;
}

/** The subject of a stored text; null is the account. */
export const subjectOf = (text: string | null): Subject | null => {
  if (text === null) return null;
  const at = text.indexOf(':');
  return { type: text.slice(0, at) as Subject['type'], id: text.slice(at + 1) };
};
