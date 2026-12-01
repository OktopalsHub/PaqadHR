import { WalletOperation } from '../../wallets/entities/wallet-operation.entity';
import { BridgeApplyOps } from './bridge-apply.ops';

function build(latest: Record<string, unknown> | null) {
  const operation = {
    id: 'op-1',
    tenantId: 'tenant-1',
    payrollItemId: 'item-1',
    payrollRunId: 'run-1',
    provider: 'bridge',
    kind: 'transfer',
    status: 'processing',
    idempotencyKey: 'payroll:run-1:item-1:bridge:1',
  };
  const operationRepo = {
    findOne: jest.fn().mockResolvedValue(operation),
    save: jest.fn(async (value: unknown) => value),
  };
  const manager = {
    getRepository: jest.fn((entity: unknown) =>
      entity === WalletOperation
        ? { ...operationRepo, findOne: jest.fn().mockResolvedValue(latest) }
        : operationRepo,
    ),
  };
  const dataSource = {
    transaction: jest.fn(async (callback: (m: typeof manager) => Promise<unknown>) =>
      callback(manager),
    ),
  };
  const itemUpdate = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const payrollItems = {
    createQueryBuilder: jest.fn().mockReturnValue(itemUpdate),
  };
  const ledger = { postInManager: jest.fn() };
  const helper = {
    releaseReservation: jest.fn().mockResolvedValue(undefined),
    transitionPayoutAttemptForOperation: jest.fn().mockResolvedValue(undefined),
    markBankPayoutForReview: jest.fn().mockResolvedValue(undefined),
  };
  const ops = new BridgeApplyOps(
    ledger as never,
    {} as never,
    operationRepo as never,
    payrollItems as never,
    dataSource as never,
    helper as never,
    {} as never,
    {} as never,
  );
  return {
    ops,
    manager,
    helper,
    ledger,
    payrollItems,
    itemUpdate,
    operationRepo,
  };
}

describe('BridgeApplyOps transfer failure handling', () => {
  it('releases the reservation inside the same transaction that marks the operation failed', async () => {
    const latest = { id: 'op-1', status: 'processing', metadata: {} };
    const { ops, manager, helper, itemUpdate } = build(latest);

    await ops.applyTransferState('transfer-1', 'returned', 'evt-1');

    expect(latest.status).toBe('failed');
    expect(helper.releaseReservation).toHaveBeenCalledWith(latest, manager);
    expect(itemUpdate.execute).toHaveBeenCalled();
    expect(helper.transitionPayoutAttemptForOperation).toHaveBeenCalled();
  });

  it('ignores a failure event for an operation that already settled', async () => {
    const latest = { id: 'op-1', status: 'completed', metadata: {} };
    const { ops, helper, itemUpdate, operationRepo } = build(latest);

    await ops.applyTransferState('transfer-1', 'returned', 'evt-1');

    expect(latest.status).toBe('completed');
    expect(helper.releaseReservation).not.toHaveBeenCalled();
    expect(itemUpdate.execute).not.toHaveBeenCalled();
    expect(operationRepo.save).not.toHaveBeenCalled();
  });

  it('still finishes the item update when a retried failure event finds the operation failed', async () => {
    const latest = { id: 'op-1', status: 'failed', metadata: {} };
    const { ops, helper, itemUpdate } = build(latest);

    await ops.applyTransferState('transfer-1', 'returned', 'evt-1');

    expect(helper.releaseReservation).not.toHaveBeenCalled();
    expect(itemUpdate.execute).toHaveBeenCalled();
  });

  it('does not settle a transfer whose reservation was already released', async () => {
    const latest = {
      id: 'op-1',
      status: 'failed',
      metadata: { sourceReservedAccountId: 'reserved-1' },
    };
    const { ops, ledger } = build(latest);

    await ops.applyTransferState('transfer-1', 'payment_processed', 'evt-2');

    expect(ledger.postInManager).not.toHaveBeenCalled();
  });

  it.each(['refund_failed', 'missing_return_policy'])(
    'holds the reservation and flags review when Bridge reports %s',
    async (state) => {
      const latest = { id: 'op-1', status: 'processing', metadata: {} };
      const { ops, helper, operationRepo, itemUpdate } = build(latest);

      await ops.applyTransferState('transfer-1', state, 'evt-1');

      expect(helper.releaseReservation).not.toHaveBeenCalled();
      expect(itemUpdate.execute).not.toHaveBeenCalled();
      expect(operationRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'requires_review' }),
      );
      expect(helper.markBankPayoutForReview).toHaveBeenCalled();
    },
  );

  it('settles an employee-started withdrawal that has no payroll item', async () => {
    const latest = {
      id: 'op-1',
      status: 'processing',
      kind: 'withdrawal',
      payrollItemId: null,
      sourceAmount: '10',
      sourceCurrency: 'USDC',
      idempotencyKey: 'withdrawal:u1:r1',
      metadata: { sourceReservedAccountId: 'res', settlementAccountId: 'clr' },
    };
    const { ops, ledger, operationRepo, itemUpdate } = build(latest);
    operationRepo.findOne.mockResolvedValue({ ...latest });

    await ops.applyTransferState('transfer-1', 'payment_processed', 'evt-1');

    expect(ledger.postInManager).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'employee_bank_withdrawal' }),
    );
    expect(latest.status).toBe('completed');
    expect(itemUpdate.execute).not.toHaveBeenCalled();
  });
});
