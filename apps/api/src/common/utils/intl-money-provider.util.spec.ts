import { PaymentProvider } from '../enums/payment-provider.enum';
import {
  resolveIntlCryptoPaymentProvider,
  resolveIntlPaymentProvider,
  resolveIntlWalletPaymentProvider,
} from './intl-money-provider.util';

describe('intl-money-provider.util', () => {
  it('routes international payroll, crypto and wallet deposits to Bachs', () => {
    expect(resolveIntlPaymentProvider()).toBe(PaymentProvider.BACHS);
    expect(resolveIntlCryptoPaymentProvider()).toBe(PaymentProvider.BACHS);
    expect(resolveIntlWalletPaymentProvider()).toBe(PaymentProvider.BACHS);
  });
});
