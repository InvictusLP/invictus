import { describe, expect, it, vi } from 'vitest';
import { inbox } from './inbox';

const ALL_ON = { 'out-of-range': true, 'near-edge': true, 'fees-ready': true, transaction: true };

describe('an alert link', () => {
  it('opens only a page of this app', () => {
    const navigate = vi.fn();
    inbox.configure({ on: ALL_ON, toast: () => {}, navigate });
    const raise = (href: string) => inbox.raise('out-of-range', 'Out of range', href);
    expect(raise('/pool/base/uniswap/v3/main/0xabc')?.href).toBe('/pool/base/uniswap/v3/main/0xabc');
    for (const href of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', 'pool/x'])
      expect(raise(href)?.href).toBeNull();
    for (const alert of inbox.list()) inbox.open(alert);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/pool/base/uniswap/v3/main/0xabc');
  });
});

describe('an alert the settings turn off', () => {
  it('is dropped by kind, fees ready included, and kept once its switch is on', () => {
    const toast = vi.fn();
    inbox.configure({ on: { ...ALL_ON, 'fees-ready': false }, toast, navigate: () => {} });
    expect(inbox.raise('fees-ready', 'ETH/USDC fees are ready')).toBeNull();
    expect(inbox.raise('near-edge', 'ETH/USDC is near the edge')?.kind).toBe('near-edge');
    inbox.configure({ on: ALL_ON, toast, navigate: () => {} });
    expect(inbox.raise('fees-ready', 'ETH/USDC fees are ready')?.kind).toBe('fees-ready');
  });
});
