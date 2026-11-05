import type { z } from 'zod';

type Def = { type: string } & Record<string, unknown>;
const defOf = (schema: unknown): Def => (schema as { _zod: { def: Def } })._zod.def;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The paths of the keys of `value` that `schema` does not name, at every depth. Parsing drops an unknown key without a
 * word; this finds it, so a request that carries one is refused instead of half-read. It only reads: the schema is not
 * changed. A union is read through the first option that accepts the value. Cost: one walk of the value, O(size).
 */
export function unknownKeys(schema: z.ZodType, value: unknown, path = ''): string[] {
  const def = defOf(schema);
  const inner = (child: unknown, at: unknown, step: string) => unknownKeys(child as z.ZodType, at, step);
  switch (def.type) {
    case 'object': {
      if (!isRecord(value)) return [];
      const shape = def.shape as Record<string, unknown>;
      return Object.entries(value).flatMap(([key, child]) => {
        const at = path === '' ? key : `${path}.${key}`;
        return Object.hasOwn(shape, key) ? inner(shape[key], child, at) : [at];
      });
    }
    case 'array':
      return Array.isArray(value) ? value.flatMap((item, i) => inner(def.element, item, `${path}[${i}]`)) : [];
    case 'record':
      return isRecord(value)
        ? Object.entries(value).flatMap(([key, child]) => inner(def.valueType, child, `${path}.${key}`))
        : [];
    case 'tuple':
      return Array.isArray(value)
        ? (def.items as unknown[]).flatMap((item, i) => inner(item, value[i], `${path}[${i}]`))
        : [];
    case 'union': {
      const option = (def.options as z.ZodType[]).find((candidate) => candidate.safeParse(value).success);
      return option ? unknownKeys(option, value, path) : [];
    }
    case 'intersection':
      return [...new Set([...unknownKeys(def.left as z.ZodType, value, path)])].filter((key) =>
        unknownKeys(def.right as z.ZodType, value, path).includes(key),
      );
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'catch':
    case 'nonoptional':
      return value === undefined || value === null ? [] : unknownKeys(def.innerType as z.ZodType, value, path);
    case 'pipe':
      return unknownKeys(def.in as z.ZodType, value, path);
    default:
      return [];
  }
}
