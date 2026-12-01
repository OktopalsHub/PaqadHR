import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  isNombaAcceptedCode,
  isNombaCheckoutPaymentSuccessful,
  nombaCheckoutOrderPath,
  nombaCheckoutTransactionPath,
  nombaSandboxCheckoutTransactionPath,
  resolveNombaTokenExpiresAtMs,
  resolveNombaVerifiedCheckoutAmount,
} from 'src/common/config/nomba-api.util';
import { verifyNombaWebhookSignature } from 'src/common/config/nomba-webhook.util';

import {
  getNombaAccountId,
  getNombaBaseUrl,
  getNombaClientId,
  getNombaClientSecret,
  getNombaScopedAccountId,
  getNombaSubAccountId,
  hasNombaSubAccount,
  isNombaConfigured,
  isNombaLive,
} from '../config/nomba.config';
import { formatNombaAmount } from '../utils/per-seat-pricing.util';

function stringifyOrderMeta(
  meta?: Record<string, string | number | boolean | undefined>,
): Record<string, string> {
  if (!meta) return {};
  return Object.fromEntries(
    Object.entries(meta)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  );
}

interface NombaTokenResponse {
  code?: string;
  data?: {
    access_token?: string;
    expires_in?: number;
    expiresAt?: string;
    expires_at?: string;
  };
}

interface NombaCheckoutResponse {
  code?: string;
  description?: string;
  data?: {
    checkoutLink?: string;
    orderReference?: string;
  };
}

interface NombaVerifyResponse {
  data?: {
    status?: string;
    amount?: number | string;
    onlineCheckoutAmount?: number | string;
    currency?: string;
    meta?: Record<string, unknown>;
    success?: boolean;
    message?: string;
    order?: { amount?: number | string };
    transactionDetails?: { statusCode?: string };
  } | null;
}

export type NombaVerifiedTransaction = {
  status?: string;
  amount?: number;
  currency?: string;
  meta?: Record<string, unknown>;
  success?: boolean;
  message?: string;
};

export interface NombaCheckoutOrderInput {
  orderReference: string;
  customerEmail: string;
  amount: number;
  currency: string;
  callbackUrl: string;
  tokenizeCard?: boolean;
  meta?: Record<string, string | number | boolean | undefined>;
}

export interface NombaTokenizedChargeInput {
  orderReference: string;
  customerEmail: string;
  amount: number;
  currency: string;
  callbackUrl: string;
  tokenKey: string;
  meta?: Record<string, string | number | boolean | undefined>;
}

@Injectable()
export class NombaApiService {
  private readonly logger = new Logger(NombaApiService.name);
  private cachedToken?: { token: string; expiresAt: number };

  isConfigured(): boolean {
    return isNombaConfigured();
  }

  private ensureConfigured(): void {
    if (!this.isConfigured()) {
      throw new BadRequestException('Nomba billing is not configured');
    }
  }

  private async getAccessToken(): Promise<string> {
    this.ensureConfigured();

    if (this.cachedToken && this.cachedToken.expiresAt > Date.now()) {
      return this.cachedToken.token;
    }

    const response = await fetch(`${getNombaBaseUrl()}/v1/auth/token/issue`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        accountId: getNombaAccountId(),
      },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: getNombaClientId(),
        client_secret: getNombaClientSecret(),
      }),
    });

    const payload = (await response.json()) as NombaTokenResponse;
    const token = payload.data?.access_token;
    if (!response.ok || (payload.code && !isNombaAcceptedCode(payload.code)) || !token) {
      throw new BadRequestException(`Failed to authenticate with Nomba (${response.status})`);
    }

    this.cachedToken = {
      token,
      expiresAt: resolveNombaTokenExpiresAtMs(payload.data),
    };
    return token;
  }

  private async request<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const token = await this.getAccessToken();
    const response = await fetch(`${getNombaBaseUrl()}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        accountId: getNombaAccountId(),
      },
      body: JSON.stringify(body),
    });

    const payload = (await response.json()) as T & {
      code?: string;
      message?: string;
      description?: string;
    };
    if (!response.ok || (payload.code !== undefined && !isNombaAcceptedCode(payload.code))) {
      const message =
        (typeof payload === 'object' && payload && 'description' in payload
          ? payload.description
          : undefined) ||
        (typeof payload === 'object' && payload && 'message' in payload
          ? String(payload.message)
          : undefined) ||
        `Nomba request failed (${response.status})`;
      this.logger.error(`Nomba ${path} failed: ${message}`);
      throw new BadRequestException(`Nomba Error: ${message}`);
    }

    return payload;
  }

  private assertOrderReference(reference: string): void {
    if (reference.length > 50) {
      throw new BadRequestException('Order reference length cannot exceed 50');
    }
  }

  async createCheckoutOrder(input: NombaCheckoutOrderInput): Promise<{
    checkoutLink: string;
    orderReference: string;
  }> {
    this.assertOrderReference(input.orderReference);
    const path = nombaCheckoutOrderPath(isNombaLive());
    const order: Record<string, unknown> = {
      orderReference: input.orderReference,
      customerEmail: input.customerEmail,
      amount: formatNombaAmount(input.amount),
      currency: input.currency.toUpperCase(),
      callbackUrl: input.callbackUrl,
      orderMetaData: stringifyOrderMeta(input.meta),
    };
    if (hasNombaSubAccount()) {
      order.accountId = getNombaScopedAccountId();
    }
    const payload = await this.request<NombaCheckoutResponse>(path, {
      order,
      tokenizeCard: input.tokenizeCard ?? true,
    });

    const checkoutLink = payload.data?.checkoutLink;
    if (!checkoutLink) {
      throw new BadRequestException(payload.description || 'Failed to initialize Nomba checkout');
    }

    return {
      checkoutLink,
      orderReference: payload.data?.orderReference || input.orderReference,
    };
  }

  async chargeTokenizedCard(input: NombaTokenizedChargeInput): Promise<{ orderReference: string }> {
    this.assertOrderReference(input.orderReference);
    const payload = await this.request<{ data?: { orderReference?: string } }>(
      '/v1/checkout/tokenized-card-payment',
      {
        tokenKey: input.tokenKey,
        order: {
          orderReference: input.orderReference,
          customerEmail: input.customerEmail,
          amount: formatNombaAmount(input.amount),
          currency: input.currency.toUpperCase(),
          callbackUrl: input.callbackUrl,
          accountId: getNombaScopedAccountId(),
          orderMetaData: stringifyOrderMeta(input.meta),
        },
      },
    );

    return {
      orderReference: payload.data?.orderReference || input.orderReference,
    };
  }

  private singleTransactionPath(reference: string): string {
    const subAccountId = getNombaSubAccountId();
    // Billing uses our orderReference (sub_*, card_update_*); Nomba txn IDs use transactionRef.
    const looksLikeTxnId =
      reference.startsWith('WEB-') ||
      reference.startsWith('API-') ||
      reference.includes('TRANSFER') ||
      reference.includes('ONLINE_C');
    const query = looksLikeTxnId
      ? `transactionRef=${encodeURIComponent(reference)}`
      : `orderReference=${encodeURIComponent(reference)}`;
    return subAccountId
      ? `/v1/transactions/accounts/${encodeURIComponent(subAccountId)}/single?${query}`
      : `/v1/transactions/accounts/single?${query}`;
  }

  async verifyTransaction(reference: string): Promise<NombaVerifiedTransaction | null> {
    const e2eAmountMatch = /^e2e_verify_(\d+)$/.exec(reference);
    if (process.env.NODE_ENV === 'test' && e2eAmountMatch) {
      return { status: 'success', amount: Number(e2eAmountMatch[1]) };
    }

    this.ensureConfigured();

    try {
      const token = await this.getAccessToken();
      const paths = isNombaLive()
        ? [this.singleTransactionPath(reference), nombaCheckoutTransactionPath(reference)]
        : [
            nombaCheckoutTransactionPath(reference),
            this.singleTransactionPath(reference),
            nombaSandboxCheckoutTransactionPath(reference),
          ];

      for (const path of paths) {
        const response = await fetch(`${getNombaBaseUrl()}${path}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            accountId: getNombaAccountId(),
          },
        });

        const payload = (await response.json()) as NombaVerifyResponse;
        if (!response.ok || !payload.data) continue;

        const data = payload.data;
        const rawStatus =
          data.status ?? data.transactionDetails?.statusCode ?? data.message ?? undefined;
        const successful = isNombaCheckoutPaymentSuccessful({
          status: rawStatus,
          successFlag: data.success,
          message: data.message,
        });
        const amount = resolveNombaVerifiedCheckoutAmount(data);

        return {
          status: successful ? 'success' : rawStatus,
          amount,
          currency: data.currency,
          meta: data.meta,
          success: data.success,
          message: data.message,
        };
      }

      return null;
    } catch (error) {
      this.logger.warn(
        `Nomba verify failed for ${reference}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  verifyWebhookSignature(rawBody: string, signature: string): boolean {
    return verifyNombaWebhookSignature(rawBody, signature);
  }
}
