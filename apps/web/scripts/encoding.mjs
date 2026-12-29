export const compressible = (path) => /\.(?:js|css|html|json|txt|svg|webmanifest)$/.test(path);

/** Negotiate the two representations written at build time. An explicit refusal overrides the wildcard. */
export function encodingFor(header = '') {
  const quality = new Map();
  for (const field of header.toLowerCase().split(',')) {
    const match = /^(br|gzip|identity|\*)\s*(?:;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/.exec(field.trim());
    if (match) quality.set(match[1], Number(match[2] ?? 1));
  }
  const wildcard = quality.get('*');
  const br = quality.get('br') ?? wildcard ?? 0;
  const gzip = quality.get('gzip') ?? wildcard ?? 0;
  const identity = quality.get('identity') ?? (wildcard === 0 ? 0 : undefined);
  if (identity > Math.max(br, gzip)) return 'identity';
  if (br || gzip) return br >= gzip ? 'br' : 'gzip';
  return identity === 0 ? null : 'identity';
}
