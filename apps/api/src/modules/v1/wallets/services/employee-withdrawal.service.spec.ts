import { PaymentProviderError } from 'src/common/providers/payment-provider.interface';

import { EmployeeWithdrawalService } from './employee-withdrawal.service';

jest.mock('src/common/config/bridge-payroll-capabilities.config', () => ({
  assertBridgePayrollCapability: () => ({ bridgeCurrency: 'usdc', bridgePaymentRail: 'ach' }),
}));

const input = { userId: 'u1', externalAccountId: 'ea1', amount: '25.5', requestId: 'r1' };

function build(options: { createTransfer?: jest.Mock; existing?: object | null } = {}) {
  const saved: unknown[] = [];
  const operations = {
    findOne: jest.fn().mockResolvedValue(options.existing ?? null),
    create: jest.fn((value: object) => ({ id: 'op1', ...value })),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const manager = { getRepository: () => ({ save: async (v: unknown) => saved.push(v) }) };
  const ledger = {
    ensureAccount: jest.fn(async (a: { accountType: string }) => ({ id: a.accountType })),
    reserveFundsInManager: jest.fn().mockResolvedValue(undefined),
    post: jest.fn().mockResolvedValue(undefined),
  };
  const bridgeApi = {
    createTransfer: options.createTransfer ?? jest.fn().mockResolvedValue({ id: 'tr_1' }),
  };
  const service = new EmployeeWithdrawalService(
    bridgeApi as never,
    ledger as never,
    { transaction: (cb: (m: unknown) => unknown) => cb(manager) } as never,
    operations as never,
    {
      findOne: jest.fn().mockResolvedValue({ id: 'w1', providerWalletId: 'bw1', network: 'SOL' }),
    } as never,
    {
      findOne: jest.fn().mockResolvedValue({
        providerCustomerId: 'cust_1',
        status: 'approved',
        kycStatus: 'approved',
        termsStatus: 'approved',
      }),
    } as never,
    {
      findOne: jest.fn().mockResolvedValue({
        tenantId: 't1',
        providerCustomerId: 'c-row',
        providerExternalAccountId: 'ext_1',
        currency: 'USD',
        country: 'US',
        sourceCurrency: 'USDC',
        network: 'SOL',
      }),
    } as never,
  );
  return { service, ledger, bridgeApi, operations, saved };
}

describe('EmployeeWithdrawalService', () => {
  it('reserves the funds, then sends one transfer keyed by the request id', async () => {
    const { service, ledger, bridgeApi } = build();

    const result = await service.withdraw(input);

    expect(ledger.reserveFundsInManager).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amount: '25.5', currency: 'USDC' }),
    );
    expect(bridgeApi.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '25.5', on_behalf_of: 'cust_1' }),
      'withdrawal:u1:r1',
    );
    expect(result.status).toBe('processing');
  });

  it('returns the earlier withdrawal when the same request id is sent again', async () => {
    const { service, bridgeApi } = build({
      existing: { id: 'op0', status: 'processing', sourceAmount: '25.5', sourceCurrency: 'USDC' },
    });

    const result = await service.withdraw(input);

    expect(result.id).toBe('op0');
    expect(bridgeApi.createTransfer).not.toHaveBeenCalled();
  });

  it('releases the funds when Bridge clearly rejects the transfer', async () => {
    const createTransfer = jest
      .fn()
      .mockRejectedValue(new PaymentProviderError('no', 'INVALID', false));
    const { service, ledger } = build({ createTransfer });

    await expect(service.withdraw(input)).rejects.toThrow('Bridge rejected the withdrawal.');

    expect(ledger.post).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'withdrawal:u1:r1:release' }),
    );
  });

  it('keeps the funds reserved when the outcome is unknown, so reconciliation decides', async () => {
    const createTransfer = jest.fn().mockRejectedValue(new Error('timeout'));
    const { service, ledger, operations } = build({ createTransfer });

    const result = await service.withdraw(input);

    expect(result.status).toBe('requires_review');
    expect(ledger.post).not.toHaveBeenCalled();
    expect(operations.update).toHaveBeenCalledWith(
      { id: 'op1', status: 'created' },
      { status: 'requires_review' },
    );
  });
});
