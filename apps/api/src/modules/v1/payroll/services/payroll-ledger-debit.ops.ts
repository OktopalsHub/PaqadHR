import { Logger } from '@nestjs/common';
import { PayrollItemStatus } from 'src/common/enums/payroll-item-status.enum';
import { PayrollStatus } from 'src/common/enums/payroll-status.enum';
import { isPayoutSuccessStatus } from 'src/common/utils/payout-status.util';
import { Repository } from 'typeorm';

import { PayrollItem } from '../entities/payroll-item.entity';
import {
  PayrollFundingLedgerEventType,
  PayrollRunFundingLedgerEntry,
} from '../entities/payroll-run-funding-ledger-entry.entity';
import { PayrollRun } from '../entities/payroll-run.entity';
import {
  fromCents,
  reservationReleaseIdempotencyKey,
  roundMoney,
  toCents,
} from './payroll-run-funding-ledger.shared';

export class LedgerDebitOps {
  private readonly logger = new Logger(LedgerDebitOps.name);

  constructor(private readonly ledgerRepository: Repository<PayrollRunFundingLedgerEntry>) {}

  /**
   * Record a debit only when the provider reports the amount removed from its source float.
   * Destination salary amounts are not a safe substitute for cross-currency Bachs debits.
   */
  async recordConfirmedPayoutDebit(input: {
    tenantId: string;
    payrollRunId: string;
    payrollItemId: string;
    amount: number;
    currency: string;
    provider: string;
    providerReference: string;
    evidence?: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    const amount = roundMoney(input.amount);
    const currency = input.currency.trim().toUpperCase();
    const providerReference = input.providerReference.trim();
    if (!Number.isFinite(amount) || amount <= 0 || !currency || !providerReference) {
      throw new Error(
        'A confirmed payout debit requires a positive amount, currency, and provider reference',
      );
    }
    const verifiedStatus =
      typeof input.evidence?.verifiedStatus === 'string'
        ? input.evidence.verifiedStatus.trim().toUpperCase()
        : '';
    if (!isPayoutSuccessStatus(verifiedStatus)) {
      throw new Error('A payout debit requires provider-confirmed terminal success evidence');
    }

    const idempotencyKey = `payout:${input.provider}:${providerReference}`;
    await this.ledgerRepository.manager.transaction(async (manager) => {
      const run = await manager.getRepository(PayrollRun).findOne({
        where: { id: input.payrollRunId, tenantId: input.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!run) throw new Error('Payroll run not found for confirmed payout debit');
      const item = await manager.getRepository(PayrollItem).findOne({
        where: { id: input.payrollItemId, payrollRunId: input.payrollRunId },
        select: { id: true },
      });
      if (!item) throw new Error('Payroll item does not belong to the payroll run being debited');

      const ledger = manager.getRepository(PayrollRunFundingLedgerEntry);
      const existing = await ledger.findOne({ where: { idempotencyKey } });
      if (existing) {
        if (
          existing.tenantId !== input.tenantId ||
          existing.payrollRunId !== input.payrollRunId ||
          existing.payrollItemId !== input.payrollItemId ||
          toCents(existing.amount) !== toCents(amount) ||
          existing.currency !== currency
        ) {
          throw new Error(
            'Payout debit reference was already allocated to a different payroll transaction',
          );
        }
      } else {
        await ledger.insert({
          tenantId: input.tenantId,
          payrollRunId: input.payrollRunId,
          payrollItemId: input.payrollItemId,
          eventType: PayrollFundingLedgerEventType.PAYOUT_CONFIRMED,
          amount: amount.toFixed(2),
          currency,
          provider: input.provider,
          providerReference,
          idempotencyKey,
          performedById: null,
          approvedById: null,
          evidence: input.evidence ?? null,
        });
      }

      // A confirmed debit consumes any active reservation for this item in the same
      // transaction. This prevents the balance from counting both the reservation and
      // the final debit. Unknown/pending outcomes never reach this method.
      const entries = await ledger.find({
        where: { tenantId: input.tenantId, payrollRunId: input.payrollRunId },
      });
      const reservations = new Map<string, PayrollRunFundingLedgerEntry>();
      const released = new Set<string>();
      for (const entry of entries) {
        if (entry.payrollItemId !== input.payrollItemId) continue;
        const evidence = entry.evidence;
        const reservationKey =
          evidence && typeof evidence.reservationKey === 'string'
            ? evidence.reservationKey
            : undefined;
        const releasedReservationKey =
          evidence && typeof evidence.releasedReservationKey === 'string'
            ? evidence.releasedReservationKey
            : undefined;
        if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_RESERVED && reservationKey) {
          reservations.set(reservationKey, entry);
        }
        if (
          entry.eventType === PayrollFundingLedgerEventType.RESERVATION_RELEASED &&
          releasedReservationKey
        ) {
          released.add(releasedReservationKey);
        }
      }

      for (const [reservationKey, reservation] of reservations) {
        if (released.has(reservationKey)) continue;
        const releaseKey = reservationReleaseIdempotencyKey(
          reservationKey,
          'payout',
          input.provider,
          providerReference,
        );
        await ledger.insert({
          tenantId: input.tenantId,
          payrollRunId: input.payrollRunId,
          payrollItemId: input.payrollItemId,
          eventType: PayrollFundingLedgerEventType.RESERVATION_RELEASED,
          amount: reservation.amount,
          currency: reservation.currency,
          provider: input.provider,
          providerReference,
          idempotencyKey: releaseKey,
          performedById: null,
          approvedById: null,
          evidence: {
            releasedReservationKey: reservationKey,
            reason: 'provider_confirmed_payout_debit',
            verifiedStatus:
              typeof input.evidence?.verifiedStatus === 'string'
                ? input.evidence.verifiedStatus
                : null,
          },
        });
      }

      let funded = 0n;
      let debited = 0n;
      for (const entry of entries) {
        if (entry.currency !== currency) continue;
        if (entry.eventType === PayrollFundingLedgerEventType.FUNDING_RECEIVED) {
          funded += toCents(entry.amount);
        } else if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_CONFIRMED) {
          debited += toCents(entry.amount);
        } else if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_REVERSED) {
          debited -= toCents(entry.amount);
        }
      }
      if (debited > funded) {
        // The provider already moved the money, so the debit must be recorded; flag the gap.
        this.logger.error(
          `Confirmed payouts exceed verified funding for run ${input.payrollRunId} (${currency}): debited ${fromCents(debited)}, funded ${fromCents(funded)}`,
        );
      }
    });
  }

  async reserveFailedPayout(input: {
    tenantId: string;
    payrollRunId: string;
    payrollItemId: string;
    amount: number;
    currency: string;
    provider: string;
    reservationKey: string;
    performedById: string;
    evidence: Record<string, string | number | boolean | null>;
  }): Promise<void> {
    const amount = roundMoney(input.amount);
    const currency = input.currency.trim().toUpperCase();
    const reservationKey = input.reservationKey.trim();
    if (!Number.isFinite(amount) || amount <= 0 || !currency || !reservationKey) {
      throw new Error('A payout reservation requires a positive amount, currency, and key');
    }

    await this.ledgerRepository.manager.transaction(async (manager) => {
      const run = await manager.getRepository(PayrollRun).findOne({
        where: { id: input.payrollRunId, tenantId: input.tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!run) throw new Error('Payroll run not found for funding reservation');
      if (run.status !== PayrollStatus.APPROVED && run.status !== PayrollStatus.PROCESSING) {
        throw new Error('Funding can only be reserved for an approved or processing payroll run');
      }

      const ledger = manager.getRepository(PayrollRunFundingLedgerEntry);
      const idempotencyKey = `reservation:${input.payrollRunId}:${reservationKey}`;
      const existing = await ledger.findOne({ where: { idempotencyKey } });
      if (existing) {
        if (
          existing.tenantId !== input.tenantId ||
          existing.payrollRunId !== input.payrollRunId ||
          existing.payrollItemId !== input.payrollItemId ||
          toCents(existing.amount) !== toCents(amount) ||
          existing.currency !== currency
        ) {
          throw new Error('Reservation key was already used for a different payout');
        }
        return;
      }

      const items = await manager.getRepository(PayrollItem).find({
        where: { payrollRunId: input.payrollRunId },
        lock: { mode: 'pessimistic_write' },
      });
      const selected = items.find((item) => item.id === input.payrollItemId);
      if (!selected || selected.status !== PayrollItemStatus.FAILED) {
        throw new Error('Only a confirmed failed payout can be reserved for retry');
      }
      if (selected.metadata?.payoutSubmissionPending === true) {
        throw new Error('Cannot reserve a payout while its submission outcome is unknown');
      }
      if (
        items.some(
          (item) =>
            item.status === PayrollItemStatus.PENDING ||
            item.status === PayrollItemStatus.PROCESSING,
        )
      ) {
        throw new Error('Cannot reserve funds while any payout outcome remains unresolved');
      }

      const entries = await ledger.find({
        where: { tenantId: input.tenantId, payrollRunId: input.payrollRunId },
      });
      const paidItemIds = new Set(
        entries
          .filter((entry) => entry.eventType === PayrollFundingLedgerEventType.PAYOUT_CONFIRMED)
          .map((entry) => entry.payrollItemId)
          .filter((id): id is string => Boolean(id)),
      );
      if (
        items.some((item) => item.status === PayrollItemStatus.PAID && !paidItemIds.has(item.id))
      ) {
        throw new Error('Cannot reserve funds until every paid payout has a confirmed debit');
      }

      const releasedKeys = new Set(
        entries
          .filter((entry) => entry.eventType === PayrollFundingLedgerEventType.RESERVATION_RELEASED)
          .map((entry) => entry.evidence?.releasedReservationKey)
          .filter((key): key is string => typeof key === 'string'),
      );
      const hasActiveReservation = entries.some(
        (entry) =>
          entry.eventType === PayrollFundingLedgerEventType.PAYOUT_RESERVED &&
          entry.payrollItemId === input.payrollItemId &&
          !releasedKeys.has(String(entry.evidence?.reservationKey ?? '')),
      );
      if (hasActiveReservation) {
        throw new Error('This payout already has an active funding reservation');
      }

      const totals = entries.reduce(
        (state, entry) => {
          if (entry.currency !== currency) return state;
          const value = toCents(entry.amount);
          if (entry.eventType === PayrollFundingLedgerEventType.FUNDING_RECEIVED) {
            state.funded += value;
          } else if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_CONFIRMED) {
            state.debited += value;
          } else if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_REVERSED) {
            state.debited -= value;
          } else if (entry.eventType === PayrollFundingLedgerEventType.PAYOUT_RESERVED) {
            state.reserved += value;
          } else if (entry.eventType === PayrollFundingLedgerEventType.RESERVATION_RELEASED) {
            state.released += value;
          }
          return state;
        },
        { funded: 0n, debited: 0n, reserved: 0n, released: 0n },
      );
      const availableCents = totals.funded - totals.debited - totals.reserved + totals.released;
      const available = fromCents(availableCents);
      if (availableCents < toCents(amount)) {
        throw new Error(
          `Insufficient verified run-scoped funds: ${available} ${currency} available`,
        );
      }

      await ledger.insert({
        tenantId: input.tenantId,
        payrollRunId: input.payrollRunId,
        payrollItemId: input.payrollItemId,
        eventType: PayrollFundingLedgerEventType.PAYOUT_RESERVED,
        amount: amount.toFixed(2),
        currency,
        provider: input.provider,
        providerReference: null,
        idempotencyKey,
        performedById: input.performedById,
        approvedById: null,
        evidence: { ...input.evidence, reservationKey },
      });
    });
  }
}
