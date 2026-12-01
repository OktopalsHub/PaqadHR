import { isBachsConfigured, isBachsWalletTopupConfigured } from '../config/bachs.config';
import { PaymentProvider } from '../enums/payment-provider.enum';

export type NgMoneyProvider = 'nomba' | 'bachs';
type LegacyPaymentProvider = Exclude<PaymentProvider, PaymentProvider.BRIDGE>;

function readEnvFirst(...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]?.trim().toLowerCase();
    if (value) return value;
  }
  return undefined;
}

/**
 * Nomba ↔ Bachs switch for NGN payroll / bank payouts.
 * Canonical: NG_PAYROLL_PROVIDER. Legacy fallback: NG_PAYMENTS_PROVIDER.
 */
export function getNgPayrollProviderPreference(): NgMoneyProvider {
  const normalized = readEnvFirst('NG_PAYROLL_PROVIDER', 'NG_PAYMENTS_PROVIDER');
  if (normalized === 'bachs') return 'bachs';
  if (normalized === 'nomba') return 'nomba';
  // Bachs is the default NGN payroll rail when configured. Explicit provider env still wins.
  if (isBachsConfigured()) return 'bachs';
  return 'nomba';
}

/** @deprecated Prefer getNgPayrollProviderPreference */
export const getNgPaymentsProviderPreference = getNgPayrollProviderPreference;

function resolveNgMoneyProvider(preferred: NgMoneyProvider): LegacyPaymentProvider {
  if (preferred === 'bachs' && isBachsConfigured()) return PaymentProvider.BACHS;
  return PaymentProvider.NOMBA;
}

/** NGN payroll / bank payouts — Nomba or Bachs. */
export function resolveNgPaymentProvider(): LegacyPaymentProvider {
  return resolveNgMoneyProvider(getNgPayrollProviderPreference());
}

/**
 * Rewards wallet deposit checkout for NG / NGN.
 * Canonical: NG_REWARDS_DEPOSIT_PROVIDER. Legacy: NG_WALLET_PAYMENTS_PROVIDER.
 * Empty → same peer as payroll.
 */
export function getNgRewardsDepositProviderPreference(): NgMoneyProvider {
  const depositPref = readEnvFirst('NG_REWARDS_DEPOSIT_PROVIDER', 'NG_WALLET_PAYMENTS_PROVIDER');
  if (depositPref === 'bachs' || depositPref === 'nomba') return depositPref;
  return getNgPayrollProviderPreference();
}

/** @deprecated Prefer getNgRewardsDepositProviderPreference */
export const getNgWalletPaymentsProviderPreference = getNgRewardsDepositProviderPreference;

export function resolveNgWalletPaymentProvider(): LegacyPaymentProvider {
  const preferred = getNgRewardsDepositProviderPreference();

  if (preferred === 'bachs') {
    if (isBachsWalletTopupConfigured('NGN')) return PaymentProvider.BACHS;
    return resolveNgMoneyProvider(getNgPayrollProviderPreference());
  }

  return PaymentProvider.NOMBA;
}

/** Rewards airtime / data / utility for NG — Nomba only. */
export function resolveNgRewardsAirtimeProvider(): LegacyPaymentProvider {
  return PaymentProvider.NOMBA;
}
