import { Module } from '@nestjs/common';

import { BachsApiService } from '../services/bachs-api.service';
import { NombaAuthService } from '../services/nomba-auth.service';
import { NombaTransferApiService } from '../services/nomba-transfer-api.service';
import { NombaTransfersService } from '../services/nomba-transfers.service';
import { PaymentProviderFactoryService } from '../services/payment-provider-factory.service';
import { BachsProvider } from './bachs.provider';
import { BachsCheckoutAdapter } from './checkout-providers/bachs-checkout.adapter';
import { NombaCheckoutAdapter } from './checkout-providers/nomba-checkout.adapter';
import { NombaProvider } from './nomba.provider';
import { BachsPayoutQuerierAdapter } from './payout-queriers/bachs-payout-querier.adapter';
import { NombaPayoutQuerierAdapter } from './payout-queriers/nomba-payout-querier.adapter';

const checkoutAdapters = [NombaCheckoutAdapter, BachsCheckoutAdapter];

const payoutQueriers = [NombaPayoutQuerierAdapter, BachsPayoutQuerierAdapter];

@Module({
  providers: [
    NombaTransferApiService,
    NombaAuthService,
    NombaTransfersService,
    NombaProvider,
    BachsApiService,
    BachsProvider,
    PaymentProviderFactoryService,
    ...checkoutAdapters,
    ...payoutQueriers,
  ],
  exports: [
    NombaTransferApiService,
    NombaAuthService,
    NombaTransfersService,
    NombaProvider,
    BachsApiService,
    BachsProvider,
    PaymentProviderFactoryService,
    ...checkoutAdapters,
    ...payoutQueriers,
  ],
})
export class PaymentsModule {}
