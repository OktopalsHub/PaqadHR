import { assertAndCanonicalizeCryptoNetwork } from './pm-validation';

describe('assertAndCanonicalizeCryptoNetwork', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.BACHS_SECRET_KEY;
    delete process.env.INTL_PAYROLL_PROVIDER;
  });

  afterAll(() => {
    process.env = env;
  });

  it('canonicalizes crypto network names', () => {
    expect(assertAndCanonicalizeCryptoNetwork('USDT', 'ethereum')).toBe('Ethereum');
    expect(assertAndCanonicalizeCryptoNetwork('USDC', 'base')).toBe('Base');
  });

  it('rejects native assets that are no longer supported crypto currencies', () => {
    // Stablecoins only — a BTC/SOL payment method must not be accepted.
    expect(() => assertAndCanonicalizeCryptoNetwork('BTC', 'bitcoin')).toThrow(
      /Unsupported network for BTC/,
    );
    expect(() => assertAndCanonicalizeCryptoNetwork('SOL', 'solana')).toThrow(
      /Unsupported network for SOL/,
    );
  });

  it('requires a network', () => {
    expect(() => assertAndCanonicalizeCryptoNetwork('USDT', '')).toThrow(/requires a network/i);
    expect(() => assertAndCanonicalizeCryptoNetwork('USDT', undefined)).toThrow(
      /requires a network/i,
    );
  });

  it('rejects Bachs USDT networks when the Bachs payout rail is not enabled', () => {
    expect(() => assertAndCanonicalizeCryptoNetwork('USDT', 'TRC20')).toThrow(
      /requires the Bachs payout rail/i,
    );
  });

  it('accepts Bachs USDT networks once BACHS_SECRET_KEY and INTL_PAYROLL_PROVIDER=bachs are set', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    expect(assertAndCanonicalizeCryptoNetwork('USDT', 'trc20')).toBe('TRC20');
    expect(assertAndCanonicalizeCryptoNetwork('USDT', 'BEP20')).toBe('BEP20');
  });

  it('does not accept Bachs USDT networks for other currencies', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    expect(() => assertAndCanonicalizeCryptoNetwork('USDC', 'TRC20')).toThrow(
      /Unsupported network for USDC/i,
    );
  });

  it('rejects unknown networks', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    expect(() => assertAndCanonicalizeCryptoNetwork('USDT', 'Dogechain')).toThrow(
      /Unsupported network for USDT/i,
    );
  });

  it('accepts every USDC network the Bachs rail delivers', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    // Chains the UI already stores keep their canonical label; Bachs-only chains get the
    // Bachs label the provider resolves the destination from.
    expect(assertAndCanonicalizeCryptoNetwork('USDC', 'base')).toBe('Base');
    expect(assertAndCanonicalizeCryptoNetwork('USDC', 'ethereum')).toBe('Ethereum');
    expect(assertAndCanonicalizeCryptoNetwork('USDC', 'solana')).toBe('Solana');
    expect(assertAndCanonicalizeCryptoNetwork('USDC', 'BEP20')).toBe('BEP20');
  });

  it('rejects a USDC chain Bachs cannot deliver instead of storing an unpayable wallet', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    expect(() => assertAndCanonicalizeCryptoNetwork('USDC', 'polygon')).toThrow(
      /Bachs payout rail delivers USDC on BEP20\/ERC20\/SOL\/BASE/,
    );
  });

  it('rejects an asset/network pair outside the Bachs delivery matrix', () => {
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.INTL_PAYROLL_PROVIDER = 'bachs';

    // Bachs has no USDT on Base, so the wallet must not be stored.
    expect(() => assertAndCanonicalizeCryptoNetwork('USDT', 'Base')).toThrow(
      /Unsupported network for USDT/i,
    );
  });
});
