const REDACTED = '[REDACTED]';
const MAX_DEPTH = 6;
const SENSITIVE_FRAGMENTS = [
  'password',
  'passcode',
  'secret',
  'token',
  'authorization',
  'cookie',
  'cvv',
  'apikey',
  'privatekey',
  'cardnumber',
  'accountnumber',
];
const SENSITIVE_EXACT = new Set(['otp', 'pin', 'bvn', 'nin']);

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return (
    SENSITIVE_EXACT.has(normalized) || SENSITIVE_FRAGMENTS.some((part) => normalized.includes(part))
  );
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        isSensitiveKey(key) ? REDACTED : redactValue(inner, depth + 1),
      ]),
    );
  }
  return value;
}

/** Masks credentials and identifiers before audit metadata is stored. */
export function redactAuditMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!metadata) return null;
  return redactValue(metadata, 0) as Record<string, unknown>;
}
