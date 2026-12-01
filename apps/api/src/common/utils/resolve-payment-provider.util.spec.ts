import { PaymentProvider } from '../enums/payment-provider.enum';
import { PaymentMethodType } from '../enums/payment-type.enum';
import { paymentProviderLabel, resolvePaymentProvider } from './resolve-payment-provider.util';

describe('resolvePaymentProvider', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.INTL_PAYROLL_PROVIDER;
  });

  afterAll(() => {
    process.env = env;
  });

  it('routes NGN fiat to Nomba', () => {
    expect(resolvePaymentProvider('NGN')).toBe(PaymentProvider.NOMBA);
  });

  it('routes USD and GBP fiat to Bachs', () => {
    expect(resolvePaymentProvider('USD')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('GBP')).toBe(PaymentProvider.BACHS);
  });

  it('routes stablecoin crypto to Bachs', () => {
    expect(resolvePaymentProvider('USDC')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDT')).toBe(PaymentProvider.BACHS);
  });

  it('refuses native assets instead of routing them to a provider that cannot pay them', () => {
    // Stablecoins only. Routing these built a payout that could only fail at the
    // provider, so they must be rejected at routing time.
    expect(() => resolvePaymentProvider('BTC')).toThrow(/not supported/);
    expect(() => resolvePaymentProvider('ETH')).toThrow(/not supported/);
    expect(() => resolvePaymentProvider('SOL')).toThrow(/not supported/);
  });

  it('routes CRYPTO method type to intl provider even for NG tenant currency', () => {
    expect(resolvePaymentProvider('NGN', PaymentMethodType.CRYPTO)).toBe(PaymentProvider.BACHS);
  });

  it('routes USDT on Bachs networks to Bachs regardless of intl preference', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';

    expect(resolvePaymentProvider('USDT', undefined, 'TRC20')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDT', undefined, 'bep20')).toBe(PaymentProvider.BACHS);
  });

  it('routes USDT on Bachs networks to Bachs even when Bachs is not configured', () => {
    // Fails loudly in the provider rather than falling back to a rail that would
    // settle USDT on a different chain.
    delete process.env.BACHS_SECRET_KEY;

    expect(resolvePaymentProvider('USDT', undefined, 'TRC20')).toBe(PaymentProvider.BACHS);
  });

  it('routes USD/EUR/GBP bank payouts to Bachs when INTL_PAYROLL_PROVIDER=bachs', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    expect(resolvePaymentProvider('USD')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('EUR')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('GBP')).toBe(PaymentProvider.BACHS);
    // No network on the method — the asset cannot be routed, so it stays on the fallback path.
    expect(resolvePaymentProvider('USDT')).toBe(PaymentProvider.BACHS);
  });

  it('routes every stablecoin/network pair Bachs delivers to Bachs', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    // Bachs delivers USDT on TRC20/BEP20/ERC20/SOL and USDC on BEP20/ERC20/SOL/BASE.
    for (const network of ['TRC20', 'BEP20', 'Ethereum', 'Solana']) {
      expect(resolvePaymentProvider('USDT', undefined, network)).toBe(PaymentProvider.BACHS);
    }
    for (const network of ['BEP20', 'Ethereum', 'Solana', 'Base']) {
      expect(resolvePaymentProvider('USDC', undefined, network)).toBe(PaymentProvider.BACHS);
    }
  });

  it('routes stablecoin pairs outside the Bachs matrix to Bachs, which rejects them', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    // TRC20 carries USDT only, and Polygon is not a Bachs chain at all.
    expect(resolvePaymentProvider('USDC', undefined, 'TRC20')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDC', undefined, 'PolygonPos')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDT', undefined, 'Base')).toBe(PaymentProvider.BACHS);
  });

  it('routes non-exclusive crypto pairs to Bachs even when it is not configured', () => {
    // There is no other crypto rail; the Bachs-exclusive chains
    // (USDT on TRC20/BEP20) route to Bachs without credentials.
    delete process.env.BACHS_SECRET_KEY;

    expect(resolvePaymentProvider('USDC', undefined, 'Base')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDT', undefined, 'Ethereum')).toBe(PaymentProvider.BACHS);
    expect(resolvePaymentProvider('USDT', undefined, 'TRC20')).toBe(PaymentProvider.BACHS);
  });

  it('labels providers', () => {
    expect(paymentProviderLabel(PaymentProvider.NOMBA)).toBe('Local bank transfer');
    expect(paymentProviderLabel(PaymentProvider.BACHS)).toBe('Bachs transfer');
  });
});
