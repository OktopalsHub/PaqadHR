/** Exact cents, rounding half away from zero on the shortest decimal form (1.005 -> 101, not 100). */
export function toCents(value: number | string): bigint {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new Error('Money amount must be a finite number');
  const magnitude = Math.abs(numeric);
  // The shortest decimal form is what the caller wrote; toFixed(10) first would round twice.
  const decimal = /e/i.test(String(magnitude)) ? magnitude.toFixed(10) : String(magnitude);
  const [whole, rawFraction = ''] = decimal.split('.');
  const fraction = rawFraction.padEnd(3, '0');
  let cents = BigInt(whole) * 100n + BigInt(fraction.slice(0, 2));
  if (fraction.charAt(2) >= '5') cents += 1n;
  return numeric < 0 ? -cents : cents;
}

export function fromCents(cents: bigint): number {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const text = `${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  return Number(negative ? `-${text}` : text);
}

export function roundMoney(value: number): number {
  return fromCents(toCents(value));
}
