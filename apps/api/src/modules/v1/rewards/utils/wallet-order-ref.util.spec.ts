import { PaymentProvider } from '../../../../common/enums/payment-provider.enum';
import {
  buildWalletTopupOrderRef,
  isBachsWalletTopupOrderRef,
  isNombaWalletTopupOrderRef,
  parseTenantIdFromWalletTopupOrderRef,
} from './wallet-order-ref.util';

describe('wallet-order-ref.util', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';

  it('parses tenant id from wb_ and wt_ order references', () => {
    for (const prefix of ['wb', 'wt']) {
      const ref = `${prefix}_${tenantId.replace(/-/g, '')}_abc123`;
      expect(parseTenantIdFromWalletTopupOrderRef(ref)).toBe(tenantId);
    }
  });

  it('returns null for non-wallet-topup refs, including removed provider prefixes', () => {
    expect(parseTenantIdFromWalletTopupOrderRef('manual-topup-abc')).toBeNull();
    for (const prefix of ['wm', 'nw', 'wf']) {
      expect(
        parseTenantIdFromWalletTopupOrderRef(`${prefix}_${tenantId.replace(/-/g, '')}_abc123`),
      ).toBeNull();
    }
  });

  it('builds unique Bachs refs with 64 bits of entropy within the 80-char DTO limit', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const refs = Array.from({ length: 64 }, () =>
        buildWalletTopupOrderRef(PaymentProvider.BACHS, tenantId),
      );
      expect(new Set(refs).size).toBe(refs.length);
      for (const ref of refs) {
        expect(ref.length).toBeLessThanOrEqual(80);
        expect(ref.slice(-16)).toMatch(/^[0-9a-f]{16}$/);
        expect(isBachsWalletTopupOrderRef(ref, tenantId)).toBe(true);
        expect(parseTenantIdFromWalletTopupOrderRef(ref)).toBe(tenantId);
      }
    } finally {
      now.mockRestore();
    }
  });

  it('builds Nomba refs within the 50-char gateway limit', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const ref = buildWalletTopupOrderRef(PaymentProvider.NOMBA, tenantId);
      expect(ref.length).toBeLessThanOrEqual(50);
      expect(isNombaWalletTopupOrderRef(ref, tenantId)).toBe(true);
      expect(ref.slice(-6)).toMatch(/^[0-9a-f]{6}$/);
    } finally {
      now.mockRestore();
    }
  });
});
