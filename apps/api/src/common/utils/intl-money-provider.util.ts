import { PaymentProvider } from '../enums/payment-provider.enum';

type LegacyPaymentProvider = Exclude<PaymentProvider, PaymentProvider.BRIDGE>;

/** International payroll and stablecoin payouts on the legacy rail — Bachs only. */
export function resolveIntlPaymentProvider(): LegacyPaymentProvider {
  return PaymentProvider.BACHS;
}

/** Crypto the Bachs matrix cannot deliver still routes to Bachs, which rejects it loudly. */
export function resolveIntlCryptoPaymentProvider(): LegacyPaymentProvider {
  return PaymentProvider.BACHS;
}

export function resolveIntlWalletPaymentProvider(): LegacyPaymentProvider {
  return PaymentProvider.BACHS;
}
