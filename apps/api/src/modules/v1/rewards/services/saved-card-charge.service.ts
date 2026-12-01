import { BadRequestException, Injectable } from '@nestjs/common';
import { isBachsConfigured } from 'src/common/config/bachs.config';
import { isNombaConfigured } from 'src/common/config/nomba.config';
import { PaymentProvider } from 'src/common/enums/payment-provider.enum';
import {
  BachsApiService,
  BachsPaymentLookupIncompleteError,
} from 'src/common/services/bachs-api.service';
import { isPaymentVerified } from 'src/common/utils/payment-status.util';

import { NombaApiService } from '../../subscriptions/services/nomba-api.service';
import {
  isAmountWithinTolerance,
  normalizeWebhookAmount,
} from '../../subscriptions/utils/per-seat-pricing.util';
import {
  WALLET_CHECKOUT_UNAVAILABLE,
  WALLET_NO_BILLING_CARD,
  WALLET_UNAVAILABLE_MEMBER,
} from '../constants/wallet-error-messages';
import { TenantWalletService } from './tenant-wallet.service';

type ChargeAudience = 'member' | 'admin';

/** Charge accepted by Bachs but not yet terminal — webhook will credit the wallet. */
export class SavedCardChargePendingError extends Error {
  constructor(readonly reference: string) {
    super('Bachs saved-card charge is still processing');
    this.name = 'SavedCardChargePendingError';
  }
}

@Injectable()
export class SavedCardChargeService {
  constructor(
    readonly _walletService: TenantWalletService,
    private readonly nombaApi: NombaApiService,
    private readonly bachsApi: BachsApiService,
  ) {}

  assertProviderAvailable(
    provider: PaymentProvider,
    tokenKey: string,
    audience: ChargeAudience,
    bachsCustomerId?: string,
  ): void {
    if (provider === PaymentProvider.BACHS) {
      if (!isBachsConfigured() || !this.bachsApi.isConfigured()) {
        throw new BadRequestException(WALLET_CHECKOUT_UNAVAILABLE);
      }
      if (!bachsCustomerId?.startsWith('cust_') || !tokenKey.startsWith('pm_')) {
        throw new BadRequestException(
          audience === 'admin' ? WALLET_NO_BILLING_CARD : WALLET_UNAVAILABLE_MEMBER,
        );
      }
      return;
    }
    if (provider === PaymentProvider.NOMBA && !isNombaConfigured()) {
      throw new BadRequestException(WALLET_CHECKOUT_UNAVAILABLE);
    }
  }

  async executeCharge(
    provider: PaymentProvider,
    tenantId: string,
    amount: number,
    currency: string,
    customerEmail: string,
    reference: string,
    description: string,
    initiatingMemberId: string,
    tokenKey: string,
    bachsCustomerId?: string,
  ): Promise<string> {
    if (provider === PaymentProvider.BACHS) {
      return this.chargeBachs(
        tenantId,
        amount,
        currency,
        reference,
        description,
        initiatingMemberId,
        tokenKey,
        bachsCustomerId ?? '',
      );
    }
    return this.chargeNomba(
      tenantId,
      amount,
      currency,
      customerEmail,
      reference,
      initiatingMemberId,
      tokenKey,
    );
  }

  private async chargeBachs(
    tenantId: string,
    amount: number,
    currency: string,
    reference: string,
    description: string,
    initiatingMemberId: string,
    paymentMethodId: string,
    customerId: string,
  ): Promise<string> {
    await this.bachsApi.createCharge({
      customerId,
      paymentMethodId,
      amount,
      currency,
      reference,
      description,
      idempotencyKey: reference,
      metadata: {
        tenantId,
        billingType: 'wallet_topup',
        initiatedByMemberId: initiatingMemberId,
      },
    });

    // Off-session charges start as processing — poll briefly; otherwise leave to webhook.
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      let verified: Awaited<ReturnType<typeof this.bachsApi.findPaymentByReference>>;
      try {
        verified = await this.bachsApi.findPaymentByReference(reference);
      } catch (error) {
        if (error instanceof BachsPaymentLookupIncompleteError) {
          throw new SavedCardChargePendingError(reference);
        }
        throw error;
      }
      if (!verified) continue;
      const status = verified.status.toLowerCase();
      if (status === 'failed') throw new Error('Bachs saved-card charge failed');
      if (status === 'succeeded' || status === 'successful' || status === 'accepted') {
        const normalizedPaid = normalizeWebhookAmount(
          Number(verified.amount ?? 0),
          amount,
          currency,
        );
        if (!Number.isFinite(normalizedPaid) || !isAmountWithinTolerance(normalizedPaid, amount)) {
          throw new Error(
            `Payment amount mismatch (expected ${amount}, got ${verified.amount ?? 'unknown'})`,
          );
        }
        return reference;
      }
    }
    throw new SavedCardChargePendingError(reference);
  }

  private async chargeNomba(
    tenantId: string,
    amount: number,
    currency: string,
    customerEmail: string,
    reference: string,
    initiatingMemberId: string,
    tokenKey: string,
  ): Promise<string> {
    const meta = {
      tenantId,
      billingType: 'wallet_topup',
      initiatedByMemberId: initiatingMemberId,
    };
    const callbackUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const charge = await this.nombaApi.chargeTokenizedCard({
      orderReference: reference,
      customerEmail,
      amount,
      currency,
      callbackUrl,
      tokenKey,
      meta,
    });
    const verified = await this.nombaApi.verifyTransaction(charge.orderReference);
    if (!verified || !isPaymentVerified(verified.status)) {
      throw new Error('Payment verification failed');
    }
    const normalizedPaid = normalizeWebhookAmount(Number(verified.amount ?? 0), amount, currency);
    if (!Number.isFinite(normalizedPaid) || !isAmountWithinTolerance(normalizedPaid, amount)) {
      throw new Error(
        `Payment amount mismatch (expected ${amount}, got ${verified.amount ?? 'unknown'})`,
      );
    }
    return charge.orderReference;
  }
}
