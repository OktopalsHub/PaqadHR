import { fromCents, roundMoney, toCents } from './payroll-run-funding-ledger.shared';

describe('payroll money helpers', () => {
  it('rounds half up on the decimal value, not the binary float', () => {
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(2.675)).toBe(2.68);
    expect(roundMoney(-1.005)).toBe(-1.01);
    expect(roundMoney(0.004)).toBe(0);
  });

  it('round-trips cents exactly and rejects non-finite input', () => {
    expect(toCents('12.34')).toBe(1234n);
    expect(fromCents(-5n)).toBe(-0.05);
    expect(() => toCents(Number.NaN)).toThrow();
  });

  it('sums many small amounts without drift', () => {
    let total = 0n;
    for (let i = 0; i < 10_000; i++) total += toCents(0.1);
    expect(fromCents(total)).toBe(1000);
  });
});
