import { roundMoney } from 'src/common/utils/money.util';

import { AdjustmentMethod } from '../../../../common/enums/adjustment-method.enum';
import { AdjustmentType } from '../../../../common/enums/adjustment-type.enum';
import type { PayrollAdjustmentDto } from '../dto/payroll-adjustment.dto';
import { roundToPayoutCurrency } from './payroll-payout-conversion.util';

const DEDUCTION_TYPES = new Set<AdjustmentType>([AdjustmentType.DEDUCTION, AdjustmentType.PENALTY]);

const CREDIT_TYPES = new Set<AdjustmentType>([
  AdjustmentType.BONUS,
  AdjustmentType.OVERTIME,
  AdjustmentType.COMMISSION,
  AdjustmentType.ALLOWANCE,
  AdjustmentType.SALARY_ADJUSTMENT,
]);

function resolveAdjustmentAmount(adjustment: PayrollAdjustmentDto, baseSalary: number): number {
  const raw =
    adjustment.method === AdjustmentMethod.PERCENTAGE
      ? (baseSalary * adjustment.value) / 100
      : adjustment.value;

  if (DEDUCTION_TYPES.has(adjustment.type)) {
    return -Math.abs(raw);
  }
  if (CREDIT_TYPES.has(adjustment.type)) {
    return Math.abs(raw);
  }
  return adjustment.value;
}

export function aggregateAdjustments(
  lines: PayrollAdjustmentDto[],
  baseSalary: number,
): { adjustments: number; deductions: number } {
  let adjustments = 0;
  let deductions = 0;

  for (const line of lines) {
    const amount = resolveAdjustmentAmount(line, baseSalary);
    if (amount >= 0) {
      adjustments += amount;
    } else {
      deductions += Math.abs(amount);
    }
  }

  return {
    adjustments: roundMoney(adjustments),
    deductions: roundMoney(deductions),
  };
}

export function collectAdjustmentsForEmployee(
  memberId: string,
  requestAdjustments: PayrollAdjustmentDto[] | undefined,
  itemMetadata: Record<string, unknown> | undefined,
): PayrollAdjustmentDto[] {
  const fromRequest =
    requestAdjustments?.filter((adjustment) => adjustment.employeeId === memberId) ?? [];
  if (fromRequest.length > 0) {
    return fromRequest;
  }
  return (itemMetadata?.adjustmentLines as PayrollAdjustmentDto[] | undefined) ?? [];
}

export function computePayrollItemAmounts(
  baseSalary: number,
  lines: PayrollAdjustmentDto[],
): {
  baseSalary: number;
  grossAmount: number;
  adjustments: number;
  deductions: number;
  netAmount: number;
} {
  const base = Number(baseSalary);
  if (!Number.isFinite(base) || !(base > 0)) {
    throw new Error('Employee pay rate must be greater than zero');
  }
  const { adjustments, deductions } = aggregateAdjustments(lines, base);
  const netAmount = roundMoney(base + adjustments - deductions);
  if (netAmount < 0) {
    throw new Error('Net pay cannot be negative after deductions');
  }
  return {
    baseSalary: base,
    grossAmount: base,
    adjustments,
    deductions,
    netAmount,
  };
}

type Amounts = ReturnType<typeof computePayrollItemAmounts>;

/**
 * Writes calculated amounts onto an item. The pay amount is the net converted at the item's stored
 * rate (1 when salary and payout currency match), so editing adjustments never changes the currency
 * the employee is paid in.
 */
export function applyAmountsToItem(
  item: {
    baseSalary: number;
    grossAmount: number;
    adjustments: number;
    deductions: number;
    netAmount: number;
    paymentAmount: number;
    paymentCurrency?: string | null;
    exchangeRate?: number | string | null;
  },
  amounts: Amounts,
  exchangeRate = Number(item.exchangeRate ?? 1) || 1,
): void {
  item.baseSalary = amounts.baseSalary;
  item.grossAmount = amounts.grossAmount;
  item.adjustments = amounts.adjustments;
  item.deductions = amounts.deductions;
  item.netAmount = amounts.netAmount;
  item.paymentAmount = roundToPayoutCurrency(
    amounts.netAmount * exchangeRate,
    item.paymentCurrency ?? 'USD',
  );
}

/** Run totals over the items that are still being paid. */
export function sumRunTotals(
  items: Array<{ grossAmount: unknown; netAmount: unknown; deductions: unknown }>,
) {
  const sum = (pick: (i: (typeof items)[number]) => unknown) =>
    roundMoney(items.reduce((total, i) => total + Number(pick(i) ?? 0), 0));
  return {
    totalGrossAmount: sum((i) => i.grossAmount),
    totalNetAmount: sum((i) => i.netAmount),
    totalDeductions: sum((i) => i.deductions),
  };
}
