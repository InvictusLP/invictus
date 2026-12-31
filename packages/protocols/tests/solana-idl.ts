import { hexToBytes, sha256, stringToBytes } from 'viem';

export type IdlField = Readonly<{ name: string; type: unknown }>;

export type AnchorIdl = Readonly<{
  address?: string;
  metadata?: Readonly<{ name?: string; version?: string; spec?: string }>;
  accounts?: readonly Readonly<{ name: string; discriminator?: readonly number[] }>[];
  events?: readonly Readonly<{ name: string; discriminator?: readonly number[] }>[];
  types?: readonly Readonly<{
    name: string;
    type: Readonly<{ kind: string; fields?: readonly IdlField[] }>;
  }>[];
}>;

const PRIMITIVE_SIZES: Readonly<Record<string, number>> = {
  u8: 1,
  i8: 1,
  bool: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  u64: 8,
  i64: 8,
  u128: 16,
  i128: 16,
  pubkey: 32,
  publicKey: 32,
};

function typeByteSize(
  type: unknown,
  types: ReadonlyMap<string, AnchorIdl['types'] extends readonly (infer T)[] | undefined ? T : never>,
): number {
  if (typeof type === 'string') {
    const size = PRIMITIVE_SIZES[type];
    if (size === undefined) throw new Error(`Unsupported Anchor IDL primitive type: ${type}`);
    return size;
  }
  if (typeof type === 'object' && type !== null) {
    if ('array' in type && Array.isArray(type.array) && type.array.length === 2) {
      const [elem, len] = type.array as [unknown, number];
      return typeByteSize(elem, types) * len;
    }
    if ('defined' in type) {
      const name = typeof type.defined === 'string' ? type.defined : (type.defined as { name: string }).name;
      const def = types.get(name);
      if (!def) throw new Error(`Missing Anchor IDL type definition: ${name}`);
      return structByteSize(def.type, types);
    }
  }
  throw new Error(`Unsupported Anchor IDL type shape: ${JSON.stringify(type)}`);
}

function structByteSize(
  def: Readonly<{ kind: string; fields?: readonly IdlField[] }>,
  types: ReadonlyMap<string, NonNullable<AnchorIdl['types']>[number]>,
): number {
  if (def.kind === 'enum') return 1;
  if (def.kind !== 'struct' || !def.fields) {
    throw new Error(`Unsupported Anchor IDL composite kind: ${def.kind}`);
  }
  return def.fields.reduce((sum, field) => sum + typeByteSize(field.type, types), 0);
}

function anchorDiscriminator(prefix: 'event' | 'account', name: string): readonly number[] {
  const hash = hexToBytes(sha256(stringToBytes(`${prefix}:${name}`)));
  return Array.from(hash.subarray(0, 8));
}

function buildTypeMap(idl: AnchorIdl) {
  return new Map((idl.types ?? []).map((t) => [t.name, t]));
}

/** Computes the lowercase hex SHA-256 of an IDL's canonical JSON representation. */
export function canonicalIdlSha256(idl: unknown): string {
  return sha256(stringToBytes(JSON.stringify(idl))).slice(2);
}

/** Computes and verifies the Anchor discriminator, fields, and exact byte size of an IDL event. */
export function idlEventLayout(
  idl: AnchorIdl,
  name: string,
): Readonly<{ discriminator: readonly number[]; byteSize: number; fields: readonly IdlField[] }> {
  const ev = idl.events?.find((e) => e.name === name);
  if (!ev) throw new Error(`Missing event ${name} in Anchor IDL`);
  const expectedDisc = anchorDiscriminator('event', name);
  if (ev.discriminator && ev.discriminator.join(',') !== expectedDisc.join(',')) {
    throw new Error(`Event ${name} discriminator mismatch: got ${ev.discriminator.join(',')}`);
  }
  const types = buildTypeMap(idl);
  const def = types.get(name);
  if (def?.type.kind !== 'struct' || !def.type.fields) {
    throw new Error(`Missing struct type ${name} in Anchor IDL`);
  }
  return {
    discriminator: ev.discriminator ?? expectedDisc,
    byteSize: 8 + structByteSize(def.type, types),
    fields: def.type.fields,
  };
}

/** Computes and verifies the Anchor discriminator and exact byte size of an IDL account. */
export function idlAccountLayout(
  idl: AnchorIdl,
  name: string,
): Readonly<{ discriminator: readonly number[]; byteSize: number }> {
  const acc = idl.accounts?.find((a) => a.name === name);
  if (!acc) throw new Error(`Missing account ${name} in Anchor IDL`);
  const expectedDisc = anchorDiscriminator('account', name);
  if (acc.discriminator && acc.discriminator.join(',') !== expectedDisc.join(',')) {
    throw new Error(`Account ${name} discriminator mismatch: got ${acc.discriminator.join(',')}`);
  }
  const types = buildTypeMap(idl);
  const def = types.get(name);
  if (!def) throw new Error(`Missing account type ${name} in Anchor IDL`);
  return {
    discriminator: acc.discriminator ?? expectedDisc,
    byteSize: 8 + structByteSize(def.type, types),
  };
}
