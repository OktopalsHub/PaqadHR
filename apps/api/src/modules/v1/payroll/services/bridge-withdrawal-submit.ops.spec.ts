import { BridgeWithdrawalSubmitOps } from './bridge-withdrawal-submit.ops';

function build(applyAffected = 1) {
  const updateBuilder = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: applyAffected }),
  };
  const operations = {
    update: jest.fn().mockResolvedValue(undefined),
    createQueryBuilder: jest.fn().mockReturnValue(updateBuilder),
  };
  const bridgeApi = {
    createTransfer: jest.fn().mockResolvedValue({ id: 'transfer-1', state: 'payment_processed' }),
  };
  const helper = {
    readProviderState: (value: unknown) => String(value),
    readProviderReceipt: () => null,
    markBankPayoutForReview: jest.fn().mockResolvedValue(undefined),
    releaseReservation: jest.fn().mockResolvedValue(undefined),
    transitionPayoutAttemptForOperation: jest.fn().mockResolvedValue(undefined),
  };
  const ops = new BridgeWithdrawalSubmitOps(
    bridgeApi as never,
    {} as never,
    operations as never,
    { createQueryBuilder: jest.fn() } as never,
    {} as never,
    helper as never,
  );
  const ctx = {
    parent: { id: 'parent-1', tenantId: 'tenant-1', payrollItemId: 'item-1' },
    destinationAmount: '100',
    destinationCurrency: 'USD',
    idempotencyKey: 'key-1',
    externalAccount: { providerExternalAccountId: 'ext-1' },
    employeeWallet: { providerWalletId: 'wallet-1' },
    customerId: 'cust-1',
    bridgeCurrency: 'usdc',
    bridgePaymentRail: 'ach',
    operation: { id: 'op-1', sourceAmount: '100', metadata: {} },
  };
  return { ops, ctx, operations, updateBuilder, helper };
}

describe('BridgeWithdrawalSubmitOps.submitWithdrawal', () => {
  it('does not rewrite or release an accepted transfer when applying its state throws', async () => {
    const { ops, ctx, updateBuilder, helper } = build();
    const applyState = jest.fn().mockRejectedValue(new Error('db blip after settle'));

    await expect(ops.submitWithdrawal(ctx as never, applyState)).rejects.toThrow('db blip');

    expect(updateBuilder.execute).not.toHaveBeenCalled();
    expect(helper.releaseReservation).not.toHaveBeenCalled();
    expect(helper.markBankPayoutForReview).not.toHaveBeenCalled();
  });

  it('marks a failed submission only while the operation is still open', async () => {
    const { ops, ctx, updateBuilder, helper } = build(0);
    const bridgeApi = (ops as unknown as { bridgeApi: { createTransfer: jest.Mock } }).bridgeApi;
    bridgeApi.createTransfer.mockRejectedValue(new Error('network'));

    await ops.submitWithdrawal(ctx as never, jest.fn());

    expect(updateBuilder.where).toHaveBeenCalledWith(
      expect.stringContaining('status IN'),
      expect.objectContaining({ statuses: ['created', 'processing'] }),
    );
    // Someone else already resolved it: no review flag and no reservation release.
    expect(helper.markBankPayoutForReview).not.toHaveBeenCalled();
    expect(helper.releaseReservation).not.toHaveBeenCalled();
  });
});
