const PAID_STATUSES = new Set([
  'success',
  'successful',
  'settled',
  'completed',
  'paid',
  'succeeded',
]);

/** True when a sync verify or webhook status indicates payment completed. */
export function isPaymentVerified(status?: string | null): boolean {
  return Boolean(status) && PAID_STATUSES.has(String(status).toLowerCase());
}
