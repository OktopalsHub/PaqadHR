import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { assertBridgePayrollCapability } from 'src/common/config/bridge-payroll-capabilities.config';
import { PaymentProviderError } from 'src/common/providers/payment-provider.interface';
import { BridgeApiService } from 'src/common/services/bridge-api.service';
import { DataSource, Repository } from 'typeorm';

import { CustodyWallet } from '../entities/custody-wallet.entity';
import { ProviderCustomer } from '../entities/provider-customer.entity';
import { ProviderExternalAccount } from '../entities/provider-external-account.entity';
import { WalletOperation } from '../entities/wallet-operation.entity';
import { WalletLedgerService } from './wallet-ledger.service';

const view = (operation: WalletOperation) => ({
  id: operation.id,
  status: operation.status,
  amount: operation.sourceAmount,
  currency: operation.sourceCurrency,
  bankCurrency: operation.destinationCurrency,
});

/**
 * Sends stablecoin from an employee's own Bridge wallet to their linked bank account.
 * Settlement and failure handling reuse the payroll webhook path (kind "withdrawal").
 */
@Injectable()
export class EmployeeWithdrawalService {
  constructor(
    private readonly bridgeApi: BridgeApiService,
    private readonly ledger: WalletLedgerService,
    private readonly dataSource: DataSource,
    @InjectRepository(WalletOperation) private readonly operations: Repository<WalletOperation>,
    @InjectRepository(CustodyWallet) private readonly wallets: Repository<CustodyWallet>,
    @InjectRepository(ProviderCustomer) private readonly customers: Repository<ProviderCustomer>,
    @InjectRepository(ProviderExternalAccount)
    private readonly externalAccounts: Repository<ProviderExternalAccount>,
  ) {}

  /** Active linked bank accounts the employee can withdraw to. */
  listAccounts(userId: string) {
    return this.externalAccounts.find({
      where: { userId, provider: 'bridge', status: 'active' },
      select: { id: true, currency: true, country: true, sourceCurrency: true, network: true },
      order: { createdAt: 'DESC' },
      take: 20,
    });
  }

  async withdraw(input: {
    userId: string;
    externalAccountId: string;
    amount: string;
    requestId: string;
  }) {
    const { userId, externalAccountId, amount, requestId } = input;
    if (!(Number(amount) > 0)) throw new BadRequestException('Enter an amount above zero.');
    const idempotencyKey = `withdrawal:${userId}:${requestId}`;
    const existing = await this.operations.findOne({ where: { idempotencyKey } });
    if (existing) return view(existing);

    const account = await this.externalAccounts.findOne({
      where: { id: externalAccountId, userId, provider: 'bridge', status: 'active' },
    });
    if (!account) throw new NotFoundException('Bank account was not found.');
    const [customer, wallet] = await Promise.all([
      this.customers.findOne({
        where: {
          id: account.providerCustomerId,
          ownerType: 'employee',
          userId,
          provider: 'bridge',
        },
        select: {
          id: true,
          providerCustomerId: true,
          status: true,
          kycStatus: true,
          termsStatus: true,
        },
      }),
      this.wallets.findOne({
        where: {
          ownerType: 'employee',
          userId,
          provider: 'bridge',
          network: account.network,
          status: 'active',
        },
        select: { id: true, providerWalletId: true, network: true },
      }),
    ]);
    if (
      !customer?.providerCustomerId ||
      customer.status !== 'approved' ||
      customer.kycStatus !== 'approved' ||
      customer.termsStatus !== 'approved'
    ) {
      throw new ConflictException('Finish Bridge identity verification before withdrawing.');
    }
    if (!wallet) throw new ConflictException('No active wallet on this network.');
    const capability = assertBridgePayrollCapability({
      operation: 'withdrawal',
      sourceCurrency: account.sourceCurrency,
      currency: account.currency,
      country: account.country,
      network: account.network,
    });
    if (!capability.bridgeCurrency || !capability.bridgePaymentRail) {
      throw new ConflictException('Bank withdrawals are not enabled for this account.');
    }

    const [available, reserved, clearing] = await Promise.all([
      this.ledger.ensureAccount({
        ownerType: 'employee',
        userId,
        accountType: 'available',
        currency: account.sourceCurrency,
        network: wallet.network,
      }),
      this.ledger.ensureAccount({
        ownerType: 'employee',
        userId,
        accountType: 'reserved',
        currency: account.sourceCurrency,
        network: wallet.network,
      }),
      this.ledger.ensureAccount({
        ownerType: 'system',
        accountType: 'clearing',
        currency: account.sourceCurrency,
        network: wallet.network,
        normalSide: 'credit',
      }),
    ]);
    const operation = this.operations.create({
      tenantId: account.tenantId,
      sourceWalletId: wallet.id,
      provider: 'bridge',
      kind: 'withdrawal',
      status: 'created',
      sourceAmount: amount,
      sourceCurrency: account.sourceCurrency,
      destinationCurrency: account.currency,
      network: wallet.network,
      idempotencyKey,
      metadata: {
        employeeUserId: userId,
        sourceAvailableAccountId: available.id,
        sourceReservedAccountId: reserved.id,
        settlementAccountId: clearing.id,
        providerExternalAccountId: account.providerExternalAccountId,
        initiatedBy: 'employee',
      },
    });
    try {
      await this.dataSource.transaction(async (manager) => {
        await this.ledger.reserveFundsInManager(manager, {
          availableAccountId: available.id,
          reservedAccountId: reserved.id,
          amount,
          currency: account.sourceCurrency,
          idempotencyKey: `${idempotencyKey}:reserve`,
          kind: 'employee_bank_withdrawal_reservation',
        });
        await manager.getRepository(WalletOperation).save(operation);
      });
    } catch (error) {
      const raced = await this.operations.findOne({ where: { idempotencyKey } });
      if (raced) return view(raced);
      throw error;
    }

    try {
      const response = await this.bridgeApi.createTransfer(
        {
          amount,
          on_behalf_of: customer.providerCustomerId,
          client_reference_id: idempotencyKey,
          source: {
            payment_rail: 'bridge_wallet',
            currency: capability.bridgeCurrency,
            bridge_wallet_id: wallet.providerWalletId,
          },
          destination: {
            payment_rail: capability.bridgePaymentRail,
            currency: account.currency.toLowerCase(),
            external_account_id: account.providerExternalAccountId,
          },
        },
        idempotencyKey,
      );
      operation.providerReference = response.id;
      operation.status = 'processing';
      await this.operations.update(
        { id: operation.id },
        { providerReference: response.id, status: 'processing' },
      );
    } catch (error) {
      // A timeout may still have created the transfer, so only a clear rejection frees the funds.
      // Anything else stays reserved and the reconciliation job resolves it.
      const rejected = error instanceof PaymentProviderError && !error.retryable;
      await this.operations.update(
        { id: operation.id, status: 'created' },
        { status: rejected ? 'failed' : 'requires_review' },
      );
      if (rejected) {
        await this.ledger.post({
          kind: 'payroll_reservation_release',
          idempotencyKey: `${idempotencyKey}:release`,
          entries: [
            {
              accountId: reserved.id,
              direction: 'debit',
              amount,
              currency: account.sourceCurrency,
            },
            {
              accountId: available.id,
              direction: 'credit',
              amount,
              currency: account.sourceCurrency,
            },
          ],
        });
        throw new BadRequestException('Bridge rejected the withdrawal.');
      }
      operation.status = 'requires_review';
    }
    return view(operation);
  }
}
