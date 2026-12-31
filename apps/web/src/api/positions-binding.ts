export const POSITIONS_BINDING_RESPONSE = 'invictus-account-binding';
export const POSITIONS_BINDING_REQUEST = 'invictus-expected-account';

export function positionsBindingEnabled() {
  return process.env.NEXT_PUBLIC_POSITIONS_BOUND_SESSION === 'true' && process.env.NEXT_PUBLIC_MOCK_MODE === 'false';
}

export function validPositionsBinding(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length === 64 && /^[0-9a-f]+$/.test(value);
}
