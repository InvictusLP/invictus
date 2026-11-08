const REDACTED = '[redacted]';

// Field names compared lowercase without `-` or `_`: authorization, x-api-key, privateKey, signed_transaction…
const SECRET_FIELDS = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'xapikey',
  'apikey',
  'dkey',
  'privatekey',
  'secret',
  'token',
  'password',
  'signature',
  'signedtransaction',
  'xtelegramuser',
  'idempotencykey',
]);

// Also any name that ends in one of these: accessToken, refresh_token, clientSecret, dbPassword…
const SECRET_SUFFIX = /(token|secret|password|apikey|privatekey)$/;

const isSecretField = (name: string): boolean => {
  const normalized = name.toLowerCase().replaceAll(/[-_]/g, '');
  return SECRET_FIELDS.has(normalized) || SECRET_SUFFIX.test(normalized);
};

const USERINFO = /(\/\/)[^\s/@?#]+@/g;
// `/v2/<key>` in the path of an RPC URL: a version segment followed by a long opaque segment.
const PATH_KEY = /(\/v\d+\/)[\w-]{16,}/g;
const QUERY_KEY = /([?&;](?:api[-_]?key|dkey|key|token|access[-_]?token|secret|signature)=)[^\s&#"']*/gi;

/** Removes the exact `secrets`, URL userinfo, keys in paths and query strings from text. */
export function redactText(text: string, secrets: readonly string[] = []): string {
  // Find all occurrences in the original input, including overlaps. For M matches, merging costs O(M log M).
  const matches: [number, number][] = [];
  for (const secret of secrets) {
    if (secret === '') continue;
    for (let start = text.indexOf(secret); start !== -1; start = text.indexOf(secret, start + 1)) {
      matches.push([start, start + secret.length]);
    }
  }
  // URL rules also inspect the original input: a partial exact match must not hide the rest of a credential.
  for (const [pattern, suffixLength] of [
    [USERINFO, 1],
    [PATH_KEY, 0],
    [QUERY_KEY, 0],
  ] as const) {
    for (const match of text.matchAll(pattern)) {
      matches.push([match.index + (match[1]?.length ?? 0), match.index + match[0].length - suffixLength]);
    }
  }
  matches.sort(([a], [b]) => a - b);
  let out = '';
  let cursor = 0;
  for (let index = 0; index < matches.length; index++) {
    const [start, initialEnd] = matches[index] as [number, number];
    let end = initialEnd;
    while (index + 1 < matches.length && (matches[index + 1] as [number, number])[0] <= end) {
      index++;
      end = Math.max(end, (matches[index] as [number, number])[1]);
    }
    out += text.slice(cursor, start) + REDACTED;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/** Copies `value` with every string redacted and every credential-named field replaced; errors become plain objects. */
export function redact(value: unknown, secrets: readonly string[] = [], seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value, secrets);
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets, seen));
  if (value instanceof Error) {
    return redact(
      { ...value, type: value.name, message: value.message, stack: value.stack, cause: value.cause },
      secrets,
      seen,
    );
  }
  if (value instanceof URL) return redactText(value.href, secrets);
  // Never a custom `toJSON`: it can rename a credential past the field rules, and pino would call it again on the copy.
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Headers) return redact(Object.fromEntries(value), secrets, seen);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => typeof inner !== 'function')
      .map(([key, inner]) => [key, isSecretField(key) ? REDACTED : redact(inner, secrets, seen)]),
  );
}
