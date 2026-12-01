import { fromCents, roundMoney, toCents } from './money.util';

describe('money.util', () => {
  it('rounds half away from zero on the written decimal', () => {
    expect(toCents('1.005')).toBe(101n);
    expect(toCents('1.00499999999')).toBe(100n);
    expect(toCents(0.1 + 0.2)).toBe(30n);
    expect(toCents(-1.005)).toBe(-101n);
    expect(toCents(0.1)).toBe(10n);
    expect(toCents(5)).toBe(500n);
    expect(toCents('12.5')).toBe(1250n);
  });

  it('handles exponent notation without throwing', () => {
    expect(toCents(1e-7)).toBe(0n);
    expect(toCents(1e20)).toBe(10n ** 22n);
  });

  it('round-trips through cents', () => {
    expect(fromCents(toCents('12.34'))).toBe(12.34);
    expect(roundMoney(2.675)).toBe(2.68);
  });

  it('rejects non-finite amounts', () => {
    expect(() => toCents(Number.NaN)).toThrow();
  });
});
