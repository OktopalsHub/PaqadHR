import { PaymentProvider } from '../enums/payment-provider.enum';
import {
  getNgPaymentsProviderPreference,
  getNgPayrollProviderPreference,
  getNgRewardsDepositProviderPreference,
  getNgWalletPaymentsProviderPreference,
  resolveNgPaymentProvider,
  resolveNgRewardsAirtimeProvider,
  resolveNgWalletPaymentProvider,
} from './ng-money-provider.util';

describe('ng-money-provider.util', () => {
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.NG_PAYROLL_PROVIDER;
    delete process.env.NG_PAYMENTS_PROVIDER;
    delete process.env.NG_REWARDS_DEPOSIT_PROVIDER;
    delete process.env.NG_WALLET_PAYMENTS_PROVIDER;
    delete process.env.NG_REWARDS_AIRTIME_PROVIDER;
    delete process.env.BACHS_SECRET_KEY;
    delete process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN;
  });

  afterAll(() => {
    process.env = env;
  });

  it('defaults NG money rails to nomba', () => {
    expect(getNgPayrollProviderPreference()).toBe('nomba');
    expect(getNgPaymentsProviderPreference()).toBe('nomba');
    expect(resolveNgPaymentProvider()).toBe(PaymentProvider.NOMBA);
    expect(resolveNgWalletPaymentProvider()).toBe(PaymentProvider.NOMBA);
    expect(resolveNgRewardsAirtimeProvider()).toBe(PaymentProvider.NOMBA);
  });

  it('routes NGN payroll to Bachs when preferred and configured', () => {
    process.env.NG_PAYROLL_PROVIDER = 'bachs';
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';

    expect(getNgPayrollProviderPreference()).toBe('bachs');
    expect(resolveNgPaymentProvider()).toBe(PaymentProvider.BACHS);
  });

  it('falls back to nomba when bachs is preferred but not configured', () => {
    process.env.NG_PAYROLL_PROVIDER = 'bachs';

    expect(resolveNgPaymentProvider()).toBe(PaymentProvider.NOMBA);
  });

  it('treats a removed provider name as the default', () => {
    process.env.NG_PAYROLL_PROVIDER = 'monnify';
    process.env.NG_REWARDS_DEPOSIT_PROVIDER = 'fincra';

    expect(getNgPayrollProviderPreference()).toBe('nomba');
    expect(resolveNgPaymentProvider()).toBe(PaymentProvider.NOMBA);
    expect(resolveNgWalletPaymentProvider()).toBe(PaymentProvider.NOMBA);
  });

  it('falls back to legacy NG_PAYMENTS_PROVIDER / NG_WALLET_PAYMENTS_PROVIDER', () => {
    process.env.NG_PAYMENTS_PROVIDER = 'nomba';
    process.env.NG_WALLET_PAYMENTS_PROVIDER = 'bachs';
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN = 'prod_ngn';

    expect(getNgPayrollProviderPreference()).toBe('nomba');
    expect(getNgWalletPaymentsProviderPreference()).toBe('bachs');
    expect(resolveNgWalletPaymentProvider()).toBe(PaymentProvider.BACHS);
  });

  it('overrides wallet deposits to Bachs without changing payroll rail', () => {
    process.env.NG_PAYROLL_PROVIDER = 'nomba';
    process.env.NG_REWARDS_DEPOSIT_PROVIDER = 'bachs';
    process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
    process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN = 'prod_ngn';

    expect(getNgRewardsDepositProviderPreference()).toBe('bachs');
    expect(resolveNgWalletPaymentProvider()).toBe(PaymentProvider.BACHS);
    expect(resolveNgPaymentProvider()).toBe(PaymentProvider.NOMBA);
  });
});
