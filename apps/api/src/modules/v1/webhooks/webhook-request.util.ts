import type { Request } from 'express';

import { isPayrollMerchantRef } from '../payroll/utils/payroll-merchant-ref.util';

type RawBodyRequest = Request & { rawBody?: Buffer };

export function getNombaRawBody(req: RawBodyRequest): string {
  return req.rawBody?.toString('utf8') ?? '';
}

export function resolveNombaSignature(headers: Record<string, string | undefined>): string {
  return headers['nomba-signature'] ?? '';
}

export function resolveNombaTimestamp(headers: Record<string, string | undefined>): string {
  return headers['nomba-timestamp'] || '';
}

export function extractNombaEventType(payload: unknown): string {
  const body = payload as { event_type?: string; eventType?: string; event?: string };
  return String(body.event_type || body.eventType || body.event || '').toLowerCase();
}

export function extractPayrollMerchantRef(payload: unknown): string | null {
  const body = payload as {
    data?: {
      meta?: { merchantTxRef?: string };
      transaction?: { merchantTxRef?: string };
      order?: { orderMetaData?: { merchantTxRef?: string } };
    };
  };
  const ref =
    body.data?.meta?.merchantTxRef ??
    body.data?.transaction?.merchantTxRef ??
    body.data?.order?.orderMetaData?.merchantTxRef ??
    '';
  return isPayrollMerchantRef(ref) ? ref : null;
}

export function isSubscriptionPaymentEvent(eventType: string): boolean {
  return (
    eventType === 'payment_success' ||
    eventType === 'payment_failed' ||
    eventType === 'payment.failure'
  );
}

/** Checkout wallet top-up shares payment_success with subscriptions; route by order meta. */
export function extractWalletTopupCheckout(payload: unknown): {
  tenantId: string;
  orderReference: string;
  amount?: number;
  initiatedByMemberId?: string;
} | null {
  return extractCheckoutByBillingType(payload, 'wallet_topup');
}

/** Payroll float top-up credits the provider disbursement balance, then auto-pays the run. */
export function extractPayrollFloatTopupCheckout(payload: unknown): {
  tenantId: string;
  orderReference: string;
  amount?: number;
  initiatedByMemberId?: string;
  payrollRunId?: string;
} | null {
  const base = extractCheckoutByBillingType(payload, 'payroll_float_topup');
  if (!base) return null;
  const body = payload as {
    data?: {
      meta?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
      order?: { orderMetaData?: Record<string, string> };
    };
  };
  const orderMeta = body.data?.order?.orderMetaData ?? {};
  const flatMeta = (body.data?.meta ?? body.data?.metadata ?? {}) as Record<string, unknown>;
  const payrollRunIdRaw = orderMeta.payrollRunId ?? flatMeta.payrollRunId;
  const payrollRunId =
    payrollRunIdRaw !== undefined &&
    payrollRunIdRaw !== null &&
    String(payrollRunIdRaw).trim() !== ''
      ? String(payrollRunIdRaw)
      : undefined;
  return { ...base, payrollRunId };
}

function extractCheckoutByBillingType(
  payload: unknown,
  expectedBillingType: string,
): {
  tenantId: string;
  orderReference: string;
  amount?: number;
  initiatedByMemberId?: string;
} | null {
  const body = payload as {
    event_type?: string;
    eventType?: string;
    data?: {
      orderReference?: string;
      amount?: number;
      meta?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
      externalID?: string;
      order?: {
        orderReference?: string;
        amount?: number;
        orderMetaData?: Record<string, string>;
      };
    };
  };
  const eventType = (body.event_type || body.eventType || '').toLowerCase();
  if (eventType !== 'payment_success') return null;

  const data = body.data;
  const order = data?.order;
  const orderMeta = order?.orderMetaData ?? {};
  const flatMeta = (data?.meta ?? data?.metadata ?? {}) as Record<string, unknown>;
  const billingType = orderMeta.billingType ?? flatMeta.billingType;
  if (billingType !== expectedBillingType) return null;

  const tenantId = orderMeta.tenantId ?? flatMeta.tenantId;
  const orderReference = order?.orderReference ?? data?.orderReference ?? data?.externalID;
  if (!tenantId || !orderReference) return null;

  const expectedRaw = orderMeta.expectedAmount ?? flatMeta.expectedAmount;
  const expectedAmount =
    expectedRaw !== undefined && expectedRaw !== null && String(expectedRaw).trim() !== ''
      ? Number(expectedRaw)
      : undefined;
  const amountFromOrder = Number(order?.amount ?? data?.amount ?? 0);
  const initiatedByRaw = orderMeta.initiatedByMemberId ?? flatMeta.initiatedByMemberId;
  const initiatedByMemberId =
    initiatedByRaw !== undefined && initiatedByRaw !== null && String(initiatedByRaw).trim() !== ''
      ? String(initiatedByRaw)
      : undefined;

  return {
    tenantId: String(tenantId),
    orderReference: String(orderReference),
    amount: Number.isFinite(expectedAmount) ? expectedAmount : amountFromOrder || undefined,
    initiatedByMemberId,
  };
}

export function extractBachsWalletTopupCheckout(payload: unknown): {
  tenantId: string;
  orderReference: string;
  amount?: number;
  initiatedByMemberId?: string;
} | null {
  const body = payload as {
    type?: string;
    data?: {
      reference?: string;
      amount_paid?: string | number;
      amount?: string | number;
      metadata?: Record<string, string>;
    };
  };
  const eventType = String(body.type ?? '').toLowerCase();
  if (eventType !== 'collection.succeeded') return null;

  const data = body.data ?? {};
  const meta = data.metadata ?? {};
  if (meta.billingType !== 'wallet_topup') return null;

  const tenantId = String(meta.tenantId ?? '').trim();
  const orderReference = String(data.reference ?? '').trim();
  if (!tenantId || !orderReference) return null;

  const expectedRaw = meta.expectedAmount;
  // collection.succeeded uses data.amount (not amount_paid).
  const amount = Number(expectedRaw ?? data.amount ?? data.amount_paid ?? 0);
  const initiatedByMemberId = String(meta.initiatedByMemberId ?? '').trim();
  return {
    tenantId,
    orderReference,
    amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
    initiatedByMemberId: initiatedByMemberId || undefined,
  };
}

/** Payroll NGN disbursements use stable payroll_{runId}_{itemId} references. */
