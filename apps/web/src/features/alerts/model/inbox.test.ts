import { describe, expect, it, vi } from 'vitest';
import { inbox } from './inbox';

describe('an alert link', () => {
  it('opens only a page of this app', () => {
    const navigate = vi.fn();
    inbox.configure({ on: { 'out-of-range': true, 'near-edge': true, transaction: true }, toast: () => {}, navigate });
    const raise = (href: string) => inbox.raise('out-of-range', 'Out of range', href);
    expect(raise('/pool/base/uniswap/v3/main/0xabc')?.href).toBe('/pool/base/uniswap/v3/main/0xabc');
    for (const href of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', 'pool/x'])
      expect(raise(href)?.href).toBeNull();
    for (const alert of inbox.list()) inbox.open(alert);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/pool/base/uniswap/v3/main/0xabc');
  });
});
