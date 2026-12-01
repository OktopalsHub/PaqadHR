import { Injectable } from '@nestjs/common';

import { PaymentProvider } from '../enums/payment-provider.enum';
import { PaymentMethodType } from '../enums/payment-type.enum';
import type { CheckoutProvider } from '../interfaces/checkout-provider.interface';
import type { PayoutStatusQuerier } from '../interfaces/payout-status-querier.interface';
import { BachsProvider } from '../providers/bachs.provider';
import { BachsCheckoutAdapter } from '../providers/checkout-providers/bachs-checkout.adapter';
import { NombaCheckoutAdapter } from '../providers/checkout-providers/nomba-checkout.adapter';
import { NombaProvider } from '../providers/nomba.provider';
import { BachsPayoutQuerierAdapter } from '../providers/payout-queriers/bachs-payout-querier.adapter';
import { NombaPayoutQuerierAdapter } from '../providers/payout-queriers/nomba-payout-querier.adapter';
import {
  paymentProviderLabel,
  resolvePaymentProvider,
} from '../utils/resolve-payment-provider.util';

@Injectable()
export class PaymentProviderFactoryService {
  private readonly checkoutAdapters: Record<string, CheckoutProvider>;
  private readonly payoutQueriers: Record<string, PayoutStatusQuerier>;

  constructor(
    private readonly nombaProvider: NombaProvider,
    private readonly bachsProvider: BachsProvider,
    readonly nombaCheckout: NombaCheckoutAdapter,
    readonly bachsCheckout: BachsCheckoutAdapter,
    readonly nombaPayoutQuerier: NombaPayoutQuerierAdapter,
    readonly bachsPayoutQuerier: BachsPayoutQuerierAdapter,
  ) {
    this.checkoutAdapters = {
      [PaymentProvider.NOMBA]: nombaCheckout,
      [PaymentProvider.BACHS]: bachsCheckout,
    };
    this.payoutQueriers = {
      [PaymentProvider.NOMBA]: nombaPayoutQuerier,
      [PaymentProvider.BACHS]: bachsPayoutQuerier,
    };
  }

  resolveProvider(currency: string, paymentMethodType?: PaymentMethodType, cryptoNetwork?: string) {
    const provider = resolvePaymentProvider(currency, paymentMethodType, cryptoNetwork);
    return provider === PaymentProvider.NOMBA ? this.nombaProvider : this.bachsProvider;
  }

  resolveProviderName(
    currency: string,
    paymentMethodType?: PaymentMethodType,
    cryptoNetwork?: string,
  ): string {
    return paymentProviderLabel(resolvePaymentProvider(currency, paymentMethodType, cryptoNetwork));
  }

  async createPayment(data: Parameters<NombaProvider['createPayment']>[0]) {
    return this.resolveProvider(data.currency).createPayment(data);
  }

  getFiatProvider(currency: string, paymentMethodType?: PaymentMethodType, cryptoNetwork?: string) {
    return this.resolveProvider(currency, paymentMethodType, cryptoNetwork);
  }

  resolveCheckoutAdapter(provider: PaymentProvider): CheckoutProvider | undefined {
    return this.checkoutAdapters[provider];
  }

  resolvePayoutQuerier(provider: PaymentProvider): PayoutStatusQuerier | undefined {
    return this.payoutQueriers[provider];
  }

  getNombaProvider() {
    return this.nombaProvider;
  }

  getBachsProvider() {
    return this.bachsProvider;
  }
}
