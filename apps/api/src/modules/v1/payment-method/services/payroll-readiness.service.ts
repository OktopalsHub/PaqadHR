import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isCryptoCurrency } from 'src/common/constants/crypto-currencies.constant';
import { getSupportedPaymentCurrencies } from 'src/common/constants/supported-payment-currencies.constant';
import { PaymentMethodStatus } from 'src/common/enums/payment-method-status.enum';
import { PaymentMethodType } from 'src/common/enums/payment-type.enum';
import type {
  PayrollPaymentIssue,
  PayrollPaymentReadiness,
} from 'src/common/interfaces/payroll-payment-readiness.interface';
import { EncryptionService } from 'src/common/services/encryption.service';
import { In, Not, Repository } from 'typeorm';

import { PaymentMethod } from '../entities/payment-method.entity';
import { requiresGlobalInstitutionCode } from '../utils/global-bank-validation.util';
import { PaymentSecurityService } from './payment-security.service';

@Injectable()
export class PayrollReadinessService {
  constructor(
    @InjectRepository(PaymentMethod)
    private readonly paymentMethodRepo: Repository<PaymentMethod>,
    private readonly paymentSecurityService: PaymentSecurityService,
    private readonly encryptionService: EncryptionService,
  ) {}

  private decryptField(value?: string | null): string | null | undefined {
    if (!value?.trim()) return value;
    if (!this.encryptionService.isEncrypted(value)) return value;
    return this.encryptionService.decrypt(value);
  }

  private withDecrypted(method: PaymentMethod | null): PaymentMethod | null {
    if (!method) return null;
    const decrypted = Object.assign(Object.create(Object.getPrototypeOf(method)), method);
    decrypted.accountNumber = this.decryptField(method.accountNumber) ?? null;
    decrypted.accountName = this.decryptField(method.accountName) ?? null;
    return decrypted;
  }

  async findPrimaryPayoutMethod(
    tenantId: string,
    memberId: string,
    currency?: string,
  ): Promise<PaymentMethod | null> {
    const methods = await this.findPrimaryPayoutMethodsByMemberIds(tenantId, [memberId], currency);
    return methods.get(memberId) ?? null;
  }

  /**
   * Bulk form of `findPrimaryPayoutMethod`: one query for many members so callers that
   * loop per employee (payroll calculation, readiness assessment) do not issue a
   * payout-method query per employee.
   */
  async findPrimaryPayoutMethodsByMemberIds(
    tenantId: string,
    memberIds: string[],
    currency?: string,
  ): Promise<Map<string, PaymentMethod | null>> {
    const result = new Map<string, PaymentMethod | null>();
    if (memberIds.length === 0) return result;
    const normalizedCurrency = currency?.trim().toUpperCase();
    const methods = await this.paymentMethodRepo.find({
      where: {
        tenantId,
        memberId: In(memberIds),
        status: Not(PaymentMethodStatus.SUSPENDED),
        ...(normalizedCurrency ? { currency: normalizedCurrency } : {}),
      },
      // Same ranking as findPrimaryPayoutMethod: primary first, then most recently
      // updated, so grouping by member below picks the same record as before.
      order: { isPrimary: 'DESC', updatedAt: 'DESC', createdAt: 'DESC' },
    });
    const methodsByMember = new Map<string, PaymentMethod[]>();
    for (const method of methods) {
      const memberMethods = methodsByMember.get(method.memberId) ?? [];
      memberMethods.push(method);
      methodsByMember.set(method.memberId, memberMethods);
    }
    for (const [memberId, memberMethods] of methodsByMember) {
      const verified = memberMethods.filter(
        (method) => method.status === PaymentMethodStatus.VERIFIED,
      );
      const primaryVerified = verified.find((method) => method.isPrimary);
      if (primaryVerified) {
        result.set(memberId, this.withDecrypted(primaryVerified));
      } else if (verified.length === 1) {
        result.set(memberId, this.withDecrypted(verified[0]));
      } else {
        result.set(memberId, null);
      }
    }
    return result;
  }

  async assessPayrollReadiness(
    tenantId: string,
    memberId: string,
    excludedFromRun = false,
    payoutCurrency?: string,
  ): Promise<PayrollPaymentReadiness> {
    const results = await this.assessBulkPayrollReadiness(
      tenantId,
      [memberId],
      excludedFromRun ? [memberId] : [],
      payoutCurrency,
    );
    return results[0];
  }

  async assessBulkPayrollReadiness(
    tenantId: string,
    memberIds: string[],
    excludedMemberIds: string[] = [],
    payoutCurrency?: string,
  ): Promise<PayrollPaymentReadiness[]> {
    const excludedSet = new Set(excludedMemberIds);
    const lockedMembers = await this.paymentSecurityService.getLockedMemberIds(tenantId, memberIds);
    const normalizedCurrency = payoutCurrency?.trim().toUpperCase();
    const assessedMemberIds = memberIds.filter((memberId) => !excludedSet.has(memberId));
    const payoutMethods = await this.findPrimaryPayoutMethodsByMemberIds(
      tenantId,
      assessedMemberIds,
      normalizedCurrency,
    );

    const results: PayrollPaymentReadiness[] = [];
    for (const memberId of memberIds) {
      if (excludedSet.has(memberId)) {
        results.push({
          memberId,
          ready: false,
          issues: ['EXCLUDED_FROM_RUN' as PayrollPaymentIssue],
          message: 'Employee was removed from this payroll run and will not be paid.',
        });
        continue;
      }

      const method = payoutMethods.get(memberId) ?? null;
      if (!method) {
        results.push({
          memberId,
          ready: false,
          issues: ['MISSING_PAYMENT_METHOD' as PayrollPaymentIssue],
          message: normalizedCurrency
            ? `Set and verify a primary payout method for ${normalizedCurrency} in payment settings.`
            : 'Add and verify a primary payout method in payment settings (any supported currency).',
        });
        continue;
      }

      const methodCurrency = (method.currency ?? 'USD').toUpperCase();
      const payoutIsCrypto = isCryptoCurrency(methodCurrency);
      const issues: PayrollPaymentIssue[] = [];

      if (!method.isVerified) issues.push('UNVERIFIED_PAYMENT_METHOD' as PayrollPaymentIssue);
      if (lockedMembers.has(memberId)) issues.push('LOCKED_PAYMENT_METHOD' as PayrollPaymentIssue);

      if (method.type === PaymentMethodType.CRYPTO || payoutIsCrypto) {
        const wallet =
          (method.metadata?.walletAddress as string | undefined) ?? method.accountNumber;
        if (!wallet?.trim()) issues.push('INCOMPLETE_WALLET_DETAILS' as PayrollPaymentIssue);
      } else {
        if (
          !method.accountNumber?.trim() ||
          !method.accountName?.trim() ||
          !method.bankName?.trim()
        )
          issues.push('INCOMPLETE_BANK_DETAILS' as PayrollPaymentIssue);
        if (methodCurrency === 'NGN' && !method.bankCode?.trim())
          issues.push('INCOMPLETE_BANK_DETAILS' as PayrollPaymentIssue);
        if (requiresGlobalInstitutionCode(methodCurrency) && !method.bankCode?.trim())
          issues.push('INCOMPLETE_BANK_DETAILS' as PayrollPaymentIssue);
        if (methodCurrency !== 'NGN' && !method.country?.trim())
          issues.push('INCOMPLETE_BANK_DETAILS' as PayrollPaymentIssue);
      }

      if (!getSupportedPaymentCurrencies().includes(methodCurrency) && !payoutIsCrypto)
        issues.push('UNSUPPORTED_CURRENCY' as PayrollPaymentIssue);

      const ready = issues.length === 0 && method.isVerified && !lockedMembers.has(memberId);
      results.push({
        memberId,
        ready,
        issues,
        message: ready
          ? `Ready to pay out to ${methodCurrency} primary account.`
          : this.buildReadinessMessage(issues, payoutIsCrypto, method.status),
        paymentMethodId: method.id,
        currency: methodCurrency,
      });
    }
    return results;
  }

  async resolvePayrollPaymentMethod(
    tenantId: string,
    memberId: string,
    currency?: string,
  ): Promise<PaymentMethod | null> {
    return this.findPrimaryPayoutMethod(tenantId, memberId, currency);
  }

  private buildReadinessMessage(
    issues: PayrollPaymentIssue[],
    payoutIsCrypto = false,
    methodStatus?: PaymentMethodStatus,
  ): string {
    if (issues.includes('MISSING_PAYMENT_METHOD' as PayrollPaymentIssue))
      return 'Set a verified primary payout method in payment settings.';
    if (issues.includes('UNVERIFIED_PAYMENT_METHOD' as PayrollPaymentIssue)) {
      if (methodStatus === PaymentMethodStatus.DRAFT) return 'Payment account is in draft.';
      if (methodStatus === PaymentMethodStatus.REJECTED)
        return 'Payment details were rejected. Update and resubmit.';
      return 'Payment details are pending verification.';
    }
    if (issues.includes('LOCKED_PAYMENT_METHOD' as PayrollPaymentIssue))
      return 'Payment settings are temporarily locked. Ask the employee to unlock.';
    if (issues.includes('INCOMPLETE_WALLET_DETAILS' as PayrollPaymentIssue))
      return 'Crypto wallet address is missing.';
    if (issues.includes('INCOMPLETE_BANK_DETAILS' as PayrollPaymentIssue))
      return 'Bank account details are incomplete.';
    if (issues.includes('UNSUPPORTED_CURRENCY' as PayrollPaymentIssue))
      return 'Primary payout currency is not supported for automated payouts.';
    if (payoutIsCrypto) return 'Complete crypto wallet details for the primary payout method.';
    return 'Employee is not ready to receive payroll.';
  }
}
