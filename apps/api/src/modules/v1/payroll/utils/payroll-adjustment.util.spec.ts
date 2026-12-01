import { AdjustmentMethod } from '../../../../common/enums/adjustment-method.enum';
import { AdjustmentType } from '../../../../common/enums/adjustment-type.enum';
import {
  aggregateAdjustments,
  applyAmountsToItem,
  sumRunTotals,
  collectAdjustmentsForEmployee,
  computePayrollItemAmounts,
} from './payroll-adjustment.util';

describe('payroll-adjustment.util', () => {
  it('computes net from base plus credits minus deductions', () => {
    const amounts = computePayrollItemAmounts(100_000, [
      {
        employeeId: 'm1',
        type: AdjustmentType.BONUS,
        method: AdjustmentMethod.FIXED_AMOUNT,
        value: 5_000,
      },
      {
        employeeId: 'm1',
        type: AdjustmentType.DEDUCTION,
        method: AdjustmentMethod.PERCENTAGE,
        value: 2,
      },
    ]);
    expect(amounts.baseSalary).toBe(100_000);
    expect(amounts.adjustments).toBe(5_000);
    expect(amounts.deductions).toBe(2_000);
    expect(amounts.netAmount).toBe(103_000);
  });

  it('rejects zero or negative base salary', () => {
    expect(() => computePayrollItemAmounts(0, [])).toThrow(/pay rate/i);
  });

  it('prefers request adjustments over metadata lines', () => {
    const lines = collectAdjustmentsForEmployee(
      'm1',
      [
        {
          employeeId: 'm1',
          type: AdjustmentType.BONUS,
          method: AdjustmentMethod.FIXED_AMOUNT,
          value: 1,
        },
      ],
      {
        adjustmentLines: [
          {
            employeeId: 'm1',
            type: AdjustmentType.DEDUCTION,
            method: AdjustmentMethod.FIXED_AMOUNT,
            value: 9,
          },
        ],
      },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].type).toBe(AdjustmentType.BONUS);
    expect(aggregateAdjustments(lines, 100).adjustments).toBe(1);
  });
});

describe('applyAmountsToItem', () => {
  const blank = () => ({
    baseSalary: 0,
    grossAmount: 0,
    adjustments: 0,
    deductions: 0,
    netAmount: 0,
    paymentAmount: 0,
  });

  it('pays the net at the stored rate, so editing adjustments keeps the payout currency amount', () => {
    const item = { ...blank(), exchangeRate: 0.9 };
    applyAmountsToItem(item, computePayrollItemAmounts(1000, []));
    expect(item.netAmount).toBe(1000);
    expect(item.paymentAmount).toBe(900);
  });

  it('pays the net as is when salary and payout currency match', () => {
    const item = { ...blank(), exchangeRate: null };
    applyAmountsToItem(item, computePayrollItemAmounts(500, []));
    expect(item.paymentAmount).toBe(500);
  });
});

describe('sumRunTotals', () => {
  it('adds up money without floating point drift', () => {
    const items = [
      { grossAmount: 0.1, netAmount: 0.1, deductions: 0 },
      { grossAmount: 0.2, netAmount: '0.2', deductions: 0.05 },
    ];
    expect(sumRunTotals(items)).toEqual({
      totalGrossAmount: 0.3,
      totalNetAmount: 0.3,
      totalDeductions: 0.05,
    });
  });
});
