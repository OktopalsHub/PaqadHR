import * as fincraConfig from 'src/common/config/fincra.config';
import * as monnifyConfig from 'src/common/config/monnify.config';
import * as nombaConfig from 'src/common/config/nomba.config';
import { PaymentProvider } from 'src/common/enums/payment-provider.enum';
import { BachsApiService } from 'src/common/services/bachs-api.service';
import { MonnifyApiService } from 'src/common/services/monnify-api.service';
import { NoahApiService } from 'src/common/services/noah-api.service';
import { PaymentProviderFactoryService } from 'src/common/services/payment-provider-factory.service';

import { NombaApiService } from '../../subscriptions/services/nomba-api.service';
import {
  WALLET_CHARGE_FAILED_ADMIN,
  WALLET_CREDIT_FAILED,
  WALLET_NO_BILLING_CARD,
  WALLET_SAVED_CARD_UNSUPPORTED,
  WALLET_UNAVAILABLE_MEMBER,
} from '../constants/wallet-error-messages';
import { WALLET_TOPUP_MAX_AMOUNT } from '../constants/wallet.constants';
import { SavedCardChargeService } from './saved-card-charge.service';
import { TenantWalletTopupService } from './tenant-wallet-topup.service';
import { TenantWalletService } from './tenant-wallet.service';

describe('TenantWalletService', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const actorMemberId = '22222222-2222-4222-8222-222222222222';

  function createWalletService(overrides?: {
    wallet?: Record<string, unknown>;
    debitUpdateAffected?: number;
    leaseAvailable?: boolean;
  }) {
    const wallet = {
      id: 'wallet-1',
      tenantId,
      currencyCode: 'NGN',
      balanceAmount: 500,
      autoTopupEnabled: false,
      autoTopupThreshold: 1000,
      autoTopupAmount: 5000,
      ...overrides?.wallet,
    };

    const txRepo = {
      create: jest.fn((data) => data),
      save: jest.fn(async (tx) => tx),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    };
    const memberRepo = {
      findOne: jest.fn(async ({ where }: { where?: { id?: string; tenantId?: string } }) =>
        where?.id && where?.tenantId === tenantId ? { id: where.id } : null,
      ),
    };

    const walletRepo = {
      findOne: jest.fn().mockResolvedValue(wallet),
      findOneOrFail: jest.fn().mockResolvedValue(wallet),
      create: jest.fn((data) => data),
      save: jest.fn(async (w) => w),
      update: jest
        .fn()
        .mockResolvedValue({ affected: overrides?.leaseAvailable === false ? 0 : 1 }),
      createQueryBuilder: jest.fn().mockReturnValue({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        setLock: jest.fn().mockReturnThis(),
        getOneOrFail: jest.fn().mockResolvedValue(wallet),
        execute: jest.fn().mockResolvedValue({
          affected: overrides?.debitUpdateAffected ?? 1,
        }),
      }),
    };

    const manager = {
      getRepository: jest.fn((entity) => {
        if (entity.name === 'TenantWallet') return walletRepo;
        if (entity.name === 'TenantWalletTransaction') return txRepo;
        if (entity.name === 'TenantMember') return memberRepo;
        return {};
      }),
    };

    const dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity.name === 'TenantWallet') return walletRepo;
        if (entity.name === 'TenantWalletTransaction') return txRepo;
        if (entity.name === 'TenantMember') return memberRepo;
        return {};
      }),
      manager,
      transaction: jest.fn(async (fn: (mgr: typeof manager) => unknown) => fn(manager)),
    };

    const tenantRecord = { id: tenantId, countryCode: 'NG', preferredCurrency: 'NGN' };
    const tenantsService = {
      findOne: jest.fn().mockResolvedValue(tenantRecord),
      getTenant: jest.fn().mockResolvedValue(tenantRecord),
    };

    const walletService = new TenantWalletService(
      dataSource as any,
      { queueActivity: jest.fn().mockResolvedValue(undefined) } as any,
      tenantsService as any,
    );

    return { walletService, walletRepo, txRepo, manager };
  }

  describe('debit', () => {
    it('throws member message when balance is insufficient', async () => {
      const { walletService, manager } = createWalletService({ debitUpdateAffected: 0 });

      await expect(
        walletService.debit(tenantId, 100, 'ref-1', 'test', actorMemberId, manager as any),
      ).rejects.toThrow(WALLET_UNAVAILABLE_MEMBER);
    });

    it('requires a tenant member', async () => {
      const { walletService, manager } = createWalletService();

      await expect(
        walletService.debit(tenantId, 100, 'ref-1', 'test', '', manager as any),
      ).rejects.toThrow('A tenant member is required for this wallet operation');
    });

    it('stores actorMemberId on the spent transaction', async () => {
      const { walletService, txRepo, manager } = createWalletService();

      await walletService.debit(tenantId, 100, 'ref-1', 'test', actorMemberId, manager as any);

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'SPENT',
          metadata: { actorMemberId },
        }),
      );
    });
  });

  describe('credit', () => {
    it('requires a tenant member for refunds', async () => {
      const { walletService, manager } = createWalletService();

      await expect(
        walletService.credit(tenantId, 100, 'REFUND', 'ref-1', 'refund', manager as any, {
          actorMemberId: '',
        }),
      ).rejects.toThrow('A tenant member is required for this wallet operation');
    });

    it('stores actorMemberId on refund metadata', async () => {
      const { walletService, txRepo, manager } = createWalletService();

      await walletService.credit(tenantId, 100, 'REFUND', 'ref-1', 'refund', manager as any, {
        actorMemberId,
      });

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'REFUND',
          metadata: expect.objectContaining({ actorMemberId }),
        }),
      );
    });
  });

  describe('currency lock', () => {
    it('does not sync currency when wallet is funded', async () => {
      const { walletService, walletRepo } = createWalletService({
        wallet: { currencyCode: 'NGN', balanceAmount: 5000 },
      });
      const tenantsService = (walletService as any).tenantsService;
      tenantsService.getTenant.mockResolvedValue({
        id: tenantId,
        countryCode: 'US',
        preferredCurrency: 'USD',
      });

      const wallet = await walletService.getWallet(tenantId);

      expect(wallet.currencyCode).toBe('NGN');
      expect(walletRepo.save).not.toHaveBeenCalled();
    });

    it('keeps NGN for funded NG tenant when preferredCurrency becomes USD', async () => {
      const { walletService, walletRepo } = createWalletService({
        wallet: { currencyCode: 'NGN', balanceAmount: 5000 },
      });
      const tenantsService = (walletService as any).tenantsService;
      tenantsService.getTenant.mockResolvedValue({
        id: tenantId,
        countryCode: 'NG',
        preferredCurrency: 'USD',
      });

      const wallet = await walletService.getWallet(tenantId);

      expect(wallet.currencyCode).toBe('NGN');
      expect(walletRepo.save).not.toHaveBeenCalled();
    });

    it('syncs currency for unfunded wallet when workspace currency changes', async () => {
      const { walletService, walletRepo } = createWalletService({
        wallet: { currencyCode: 'USD', balanceAmount: 0 },
      });
      const tenantsService = (walletService as any).tenantsService;
      tenantsService.getTenant.mockResolvedValue({
        id: tenantId,
        countryCode: 'US',
        preferredCurrency: 'EUR',
      });

      const wallet = await walletService.getWallet(tenantId);

      expect(wallet.currencyCode).toBe('EUR');
      expect(walletRepo.save).toHaveBeenCalled();
    });
  });

  describe('updateAutoTopupConfig', () => {
    it('rejects enabling auto-topup when wallet provider is Fincra', async () => {
      const originalWalletPref = process.env.NG_REWARDS_DEPOSIT_PROVIDER;
      process.env.NG_REWARDS_DEPOSIT_PROVIDER = 'fincra';
      // Provider fallback depends on which gateways have credentials in the machine's env.
      const spies = [
        jest.spyOn(fincraConfig, 'isFincraConfigured').mockReturnValue(true),
        jest.spyOn(nombaConfig, 'isNombaConfigured').mockReturnValue(false),
        jest.spyOn(monnifyConfig, 'isMonnifyConfigured').mockReturnValue(false),
      ];

      try {
        const { walletService } = createWalletService();
        await expect(
          walletService.updateAutoTopupConfig(tenantId, true, 1000, 5000, actorMemberId),
        ).rejects.toThrow(WALLET_SAVED_CARD_UNSUPPORTED);
      } finally {
        for (const spy of spies) spy.mockRestore();
        if (originalWalletPref === undefined) {
          delete process.env.NG_REWARDS_DEPOSIT_PROVIDER;
        } else {
          process.env.NG_REWARDS_DEPOSIT_PROVIDER = originalWalletPref;
        }
      }
    });
  });
});

describe('TenantWalletTopupService', () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const actorMemberId = '22222222-2222-4222-8222-222222222222';
  const walletTopupRef = `wt_${tenantId.replace(/-/g, '')}_ref1`;
  const bachsWalletTopupRef = `wb_${tenantId.replace(/-/g, '')}_ref1`;
  const originalNombaClientId = process.env.NOMBA_CLIENT_ID;
  const originalNombaClientSecret = process.env.NOMBA_CLIENT_SECRET;
  const originalNombaAccountId = process.env.NOMBA_PARENT_ACCOUNT_ID;
  const originalNgProvider = process.env.NG_PAYROLL_PROVIDER;
  const originalNgWalletProvider = process.env.NG_REWARDS_DEPOSIT_PROVIDER;
  const originalBachsWalletNgn = process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN;
  const originalBachsWalletUsd = process.env.BACHS_WALLET_TOPUP_PRODUCT_USD;

  beforeEach(() => {
    process.env.NOMBA_CLIENT_ID = 'client-id';
    process.env.NOMBA_CLIENT_SECRET = 'client-secret';
    process.env.NOMBA_PARENT_ACCOUNT_ID = 'account-id';
    process.env.NG_PAYROLL_PROVIDER = 'nomba';
    delete process.env.NG_REWARDS_DEPOSIT_PROVIDER;
    delete process.env.NG_PAYMENTS_PROVIDER;
    delete process.env.NG_WALLET_PAYMENTS_PROVIDER;
    delete process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN;
    delete process.env.BACHS_WALLET_TOPUP_PRODUCT_USD;
  });

  afterEach(() => {
    process.env.NOMBA_CLIENT_ID = originalNombaClientId;
    process.env.NOMBA_CLIENT_SECRET = originalNombaClientSecret;
    process.env.NOMBA_PARENT_ACCOUNT_ID = originalNombaAccountId;
    if (originalNgProvider === undefined) {
      delete process.env.NG_PAYROLL_PROVIDER;
    } else {
      process.env.NG_PAYROLL_PROVIDER = originalNgProvider;
    }
    if (originalNgWalletProvider === undefined) {
      delete process.env.NG_REWARDS_DEPOSIT_PROVIDER;
    } else {
      process.env.NG_REWARDS_DEPOSIT_PROVIDER = originalNgWalletProvider;
    }
    if (originalBachsWalletNgn === undefined) {
      delete process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN;
    } else {
      process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN = originalBachsWalletNgn;
    }
    if (originalBachsWalletUsd === undefined) {
      delete process.env.BACHS_WALLET_TOPUP_PRODUCT_USD;
    } else {
      process.env.BACHS_WALLET_TOPUP_PRODUCT_USD = originalBachsWalletUsd;
    }
  });

  function createTopupService(overrides?: {
    wallet?: Record<string, unknown>;
    nombaCharge?: jest.Mock;
    nombaVerify?: jest.Mock;
    monnifyVerify?: jest.Mock;
    monnifyCharge?: jest.Mock;
    bachsFindPayment?: jest.Mock;
    paymentMethodId?: string | null;
    usageMetrics?: Record<string, unknown>;
    tenantCountryCode?: string;
    walletCurrency?: string;
    lockAvailable?: boolean;
    leaseAvailable?: boolean;
  }) {
    const lockAvailable = overrides?.lockAvailable ?? true;
    const wallet = {
      id: 'wallet-1',
      tenantId,
      currencyCode: overrides?.walletCurrency ?? 'NGN',
      balanceAmount: 500,
      autoTopupEnabled: false,
      autoTopupThreshold: 1000,
      autoTopupAmount: 5000,
      ...overrides?.wallet,
    };

    const txRepo = {
      create: jest.fn((data) => data),
      save: jest.fn(async (tx) => tx),
      findOne: jest.fn().mockResolvedValue(null),
    };

    const walletRepo = {
      findOne: jest.fn().mockResolvedValue(wallet),
      findOneOrFail: jest.fn().mockResolvedValue(wallet),
      create: jest.fn((data) => data),
      save: jest.fn(async (w) => w),
      update: jest
        .fn()
        .mockResolvedValue({ affected: overrides?.leaseAvailable === false ? 0 : 1 }),
      createQueryBuilder: jest.fn().mockReturnValue({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        execute: jest
          .fn()
          .mockResolvedValue({ affected: overrides?.leaseAvailable === false ? 0 : 1 }),
        setLock: jest.fn().mockReturnThis(),
        getOneOrFail: jest.fn().mockResolvedValue(wallet),
      }),
    };

    const subscription = {
      paymentMethodId:
        overrides?.paymentMethodId !== undefined ? overrides.paymentMethodId : 'tok-1',
      usageMetrics: overrides?.usageMetrics ?? null,
      paymentMethodLastFour: null as string | null,
      paymentMethodBrand: null as string | null,
    };
    const subscriptionRepo = {
      findOne: jest.fn(async () => subscription),
      save: jest.fn(async (row) => row),
      createQueryBuilder: jest.fn().mockReturnValue({
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(subscription),
      }),
    };

    const manager = {
      query: jest.fn().mockResolvedValue([{ locked: lockAvailable }]),
      getRepository: jest.fn((entity) => {
        if (entity.name === 'TenantWallet') return walletRepo;
        if (entity.name === 'TenantWalletTransaction') return txRepo;
        if (entity.name === 'TenantSubscription') return subscriptionRepo;
        return {};
      }),
    };

    const dataSource = {
      getRepository: jest.fn((entity) => {
        if (entity.name === 'TenantWallet') return walletRepo;
        if (entity.name === 'TenantWalletTransaction') return txRepo;
        if (entity.name === 'TenantSubscription') return subscriptionRepo;
        return {};
      }),
      manager,
      transaction: jest.fn(async (fn: (mgr: typeof manager) => Promise<unknown>) => fn(manager)),
    };

    const nombaApi = {
      isConfigured: jest.fn().mockReturnValue(true),
      chargeTokenizedCard:
        overrides?.nombaCharge ?? jest.fn().mockResolvedValue({ orderReference: 'order-1' }),
      verifyTransaction:
        overrides?.nombaVerify ?? jest.fn().mockResolvedValue({ status: 'success', amount: 5000 }),
      createCheckoutOrder: jest.fn().mockResolvedValue({
        checkoutLink: 'https://checkout.nomba.com/test',
        orderReference: 'wallet-topup-ref',
      }),
    };

    const noahApi = {
      isConfigured: jest.fn().mockReturnValue(true),
      createPayinCheckout: jest.fn().mockResolvedValue({
        checkoutLink: 'https://checkout.noah.com/test',
        orderReference: 'nw_wallet-topup-ref',
      }),
      verifyTransaction: jest.fn().mockResolvedValue({ status: 'success', amount: 5000 }),
      chargeSavedPaymentMethod: jest.fn().mockResolvedValue({ orderReference: 'nw_charge_1' }),
    };

    const emailService = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const tenantRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: tenantId,
        name: 'Acme Corp',
        slug: 'acme',
        countryCode: overrides?.tenantCountryCode ?? 'NG',
        createdBy: { email: 'billing@test.com' },
      }),
    };

    const walletService = {
      ensureWallet: jest.fn().mockResolvedValue(wallet),
      credit: jest.fn().mockResolvedValue(wallet),
    };

    const monnifyApi = {
      isConfigured: jest.fn().mockReturnValue(true),
      initializeTransaction: jest.fn(),
      chargeCardToken:
        overrides?.monnifyCharge ??
        jest.fn().mockResolvedValue({ paymentReference: 'wm_charge_1', paid: true, amount: 5000 }),
      verifyTransaction:
        overrides?.monnifyVerify ??
        jest.fn().mockResolvedValue({ paid: true, amount: 2500, currency: 'NGN' }),
    };

    const bachsApi = {
      isConfigured: jest.fn().mockReturnValue(true),
      findOrCreateCustomer: jest.fn().mockResolvedValue({ customer_id: 'cust_test' }),
      createWalletTopupCheckout: jest
        .fn()
        .mockImplementation(async (input: { reference: string }) => ({
          checkout_url: 'https://checkout.bachs.io/test',
          checkout_id: 'cs_test',
          reference: input.reference,
        })),
      findPaymentByReference:
        overrides?.bachsFindPayment ??
        jest.fn().mockResolvedValue({ status: 'succeeded', amount: 2500 }),
      createCharge: jest.fn().mockResolvedValue({ payment_id: 'ch_1', status: 'succeeded' }),
    };

    const nombaAdapter = {
      provider: PaymentProvider.NOMBA,
      isConfigured: () => true,
      createCheckout: jest.fn(
        async (input: {
          orderReference: string;
          amount: number;
          currency: string;
          customerEmail: string;
          callbackUrl: string;
          meta: Record<string, unknown>;
        }) => {
          await nombaApi.createCheckoutOrder({
            amount: input.amount,
            currency: input.currency,
            customerEmail: input.customerEmail,
            tokenizeCard: false,
            orderReference: input.orderReference,
            callbackUrl: input.callbackUrl,
            meta: input.meta,
          });
          return {
            checkoutLink: 'https://checkout.nomba.com/test',
            orderReference: input.orderReference,
          };
        },
      ),
      verifyCheckout: jest.fn(async (input: { orderReference: string }) => {
        const v = await nombaApi.verifyTransaction(input.orderReference);
        return { status: v.status, amount: v.amount };
      }),
    };

    const monnifyAdapter = {
      provider: PaymentProvider.MONNIFY,
      isConfigured: () => true,
      createCheckout: jest.fn(),
      verifyCheckout: jest.fn(async (input: { orderReference: string }) => {
        const v = (await monnifyApi.verifyTransaction(input.orderReference)) as {
          paid?: boolean;
          amount?: number;
          cardToken?: string;
          customerEmail?: string;
          cardLastFour?: string;
          cardBrand?: string;
        };
        return {
          status: v.paid ? 'success' : 'failed',
          amount: v.amount,
          cardToken: v.cardToken,
          customerEmail: v.customerEmail,
          cardLastFour: v.cardLastFour,
          cardBrand: v.cardBrand,
        };
      }),
    };

    const bachsAdapter = {
      provider: PaymentProvider.BACHS,
      isConfigured: () => true,
      createCheckout: jest.fn(
        async (input: {
          orderReference: string;
          amount: number;
          currency: string;
          customerEmail: string;
          customerName: string;
          meta: Record<string, unknown>;
          bachsCustomerId?: string;
          savePaymentMethod?: boolean;
        }) => {
          const session = await bachsApi.createWalletTopupCheckout({
            amount: input.amount,
            currency: input.currency,
            customerEmail: input.customerEmail,
            reference: input.orderReference,
            customerId: input.bachsCustomerId,
            savePaymentMethod: input.savePaymentMethod,
            metadata: input.meta,
          });
          return {
            checkoutLink: session.checkout_url,
            orderReference: session.reference ?? input.orderReference,
          };
        },
      ),
      verifyCheckout: jest.fn(async (input: { orderReference: string }) => {
        const payment = await bachsApi.findPaymentByReference(input.orderReference);
        return {
          status:
            payment.status === 'succeeded' || payment.status === 'accepted'
              ? 'success'
              : payment.status,
          amount: payment.amount,
        };
      }),
    };

    const factory = {
      resolveCheckoutAdapter: jest.fn((provider: PaymentProvider) => {
        if (provider === PaymentProvider.BACHS) return bachsAdapter;
        if (provider === PaymentProvider.MONNIFY) return monnifyAdapter;
        return nombaAdapter;
      }),
    };

    const subscriptionsService = {
      getTenantSubscription: jest.fn().mockResolvedValue(subscription),
    };
    const tenantSettingsService = {
      getTenantSettings: jest.fn().mockResolvedValue({
        settings: { billing: { contactEmail: 'billing@test.com' } },
      }),
    };

    const savedCardCharge = new SavedCardChargeService(
      walletService as unknown as TenantWalletService,
      nombaApi as unknown as NombaApiService,
      monnifyApi as unknown as MonnifyApiService,
      noahApi as unknown as NoahApiService,
      bachsApi as unknown as BachsApiService,
    );

    const topupService = new TenantWalletTopupService(
      dataSource as never,
      walletService as never,
      factory as unknown as PaymentProviderFactoryService,
      bachsApi as unknown as BachsApiService,
      subscriptionsService as never,
      emailService as never,
      savedCardCharge,
      tenantSettingsService as never,
      tenantRepository as never,
      subscriptionRepo as never,
    );

    return {
      topupService,
      walletService,
      savedCardCharge,
      txRepo,
      nombaApi,
      noahApi,
      monnifyApi,
      bachsApi,
      emailService,
      manager,
      walletRepo,
      subscriptionRepo,
      subscription,
    };
  }

  describe('maybeAutoTopupAfterDebit', () => {
    it('charges the provider only once when two debits trigger auto-topup concurrently', async () => {
      let releaseCharge!: () => void;
      let resolveChargeStarted!: () => void;
      const chargeStarted = new Promise<void>((resolve) => {
        resolveChargeStarted = resolve;
      });
      const { topupService, nombaApi, walletRepo } = createTopupService({
        wallet: {
          autoTopupEnabled: true,
          autoTopupThreshold: 1000,
          autoTopupAmount: 5000,
          balanceAmount: 500,
        },
        nombaCharge: jest.fn(
          () =>
            new Promise((resolveCharge) => {
              resolveChargeStarted();
              releaseCharge = () => resolveCharge({ orderReference: 'order-1' });
            }),
        ),
      });
      const wallet = await walletRepo.findOne();

      walletRepo.update.mockImplementation(async (_id, changes) => {
        Object.assign(wallet, changes);
        return { affected: 1 };
      });

      const first = topupService.maybeAutoTopupAfterDebit(tenantId, actorMemberId);
      await chargeStarted;
      const second = topupService.maybeAutoTopupAfterDebit(tenantId, actorMemberId);
      releaseCharge();
      await Promise.all([first, second]);

      expect(nombaApi.chargeTokenizedCard).toHaveBeenCalledTimes(1);
    });

    it('does nothing when another auto top-up for the tenant holds the lock', async () => {
      const { topupService, nombaApi } = createTopupService({
        wallet: {
          autoTopupEnabled: true,
          autoTopupThreshold: 1000,
          autoTopupAmount: 5000,
          balanceAmount: 500,
          autoTopupLeaseExpiresAt: new Date(Date.now() + 60_000),
        },
        leaseAvailable: false,
      });

      await topupService.maybeAutoTopupAfterDebit(tenantId, actorMemberId);

      expect(nombaApi.chargeTokenizedCard).not.toHaveBeenCalled();
    });

    it('throws when auto-topup charge fails', async () => {
      const { topupService, nombaApi, emailService } = createTopupService({
        wallet: {
          autoTopupEnabled: true,
          autoTopupThreshold: 1000,
          autoTopupAmount: 5000,
          balanceAmount: 500,
        },
        nombaCharge: jest.fn().mockRejectedValue(new Error('card declined')),
      });

      await expect(topupService.maybeAutoTopupAfterDebit(tenantId, actorMemberId)).rejects.toThrow(
        WALLET_UNAVAILABLE_MEMBER,
      );

      expect(nombaApi.chargeTokenizedCard).toHaveBeenCalled();
      expect(emailService.sendEmail).toHaveBeenCalled();
    });
  });

  describe('manualTopup', () => {
    it('throws billing card message when subscription has no tokenized card', async () => {
      const { topupService, nombaApi, emailService } = createTopupService({
        paymentMethodId: null,
      });

      await expect(topupService.manualTopup(tenantId, 5000, actorMemberId)).rejects.toThrow(
        WALLET_NO_BILLING_CARD,
      );

      expect(nombaApi.chargeTokenizedCard).not.toHaveBeenCalled();
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('throws admin message when verification fails', async () => {
      const { topupService, walletService, emailService } = createTopupService({
        nombaVerify: jest.fn().mockResolvedValue({ status: 'failed', amount: 5000 }),
      });

      await expect(topupService.manualTopup(tenantId, 5000, actorMemberId)).rejects.toThrow(
        WALLET_CHARGE_FAILED_ADMIN,
      );

      expect(walletService.credit).not.toHaveBeenCalled();
      expect(emailService.sendEmail).toHaveBeenCalled();
    });

    it('does not send charge-failed email when payment succeeds but credit fails', async () => {
      const { topupService, walletService, emailService } = createTopupService({});
      walletService.credit.mockRejectedValue(new Error('db deadlock'));

      await expect(topupService.manualTopup(tenantId, 5000, actorMemberId)).rejects.toThrow(
        WALLET_CREDIT_FAILED,
      );

      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });
  });

  describe('createTopupCheckout', () => {
    it('creates checkout with wallet_topup billing meta', async () => {
      const { topupService, nombaApi } = createTopupService();

      const result = await topupService.createTopupCheckout(tenantId, 2500, actorMemberId);

      expect(result.checkoutUrl).toBe('https://checkout.nomba.com/test');
      expect(nombaApi.createCheckoutOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 2500,
          currency: 'NGN',
          customerEmail: 'billing@test.com',
          tokenizeCard: false,
          meta: expect.objectContaining({
            tenantId,
            billingType: 'wallet_topup',
            expectedAmount: '2500',
            initiatedByMemberId: actorMemberId,
          }),
        }),
      );
      const orderReference = nombaApi.createCheckoutOrder.mock.calls[0][0].orderReference;
      expect(orderReference).toMatch(new RegExp(`^wt_${tenantId.replace(/-/g, '')}_`));
      expect(orderReference.length).toBeLessThanOrEqual(50);
      expect(nombaApi.createCheckoutOrder.mock.calls[0][0].callbackUrl).toContain(
        '/acme/settings?tab=rewards&wallet_topup=done',
      );
    });

    it('rejects non-positive amounts', async () => {
      const { topupService, nombaApi } = createTopupService();

      await expect(topupService.createTopupCheckout(tenantId, 0, actorMemberId)).rejects.toThrow(
        'Top up amount must be greater than 0',
      );
      expect(nombaApi.createCheckoutOrder).not.toHaveBeenCalled();
    });

    it('rejects amounts above the configured max', async () => {
      const { topupService, nombaApi } = createTopupService();

      await expect(
        topupService.createTopupCheckout(tenantId, WALLET_TOPUP_MAX_AMOUNT + 1, actorMemberId),
      ).rejects.toThrow(`Top up amount cannot exceed ${WALLET_TOPUP_MAX_AMOUNT}`);
      expect(nombaApi.createCheckoutOrder).not.toHaveBeenCalled();
    });
  });

  describe('completeCheckoutTopup', () => {
    it('rejects successful checkout without a tenant member', async () => {
      const { topupService, walletService } = createTopupService({
        nombaVerify: jest.fn().mockResolvedValue({ status: 'success', amount: 2500 }),
      });

      await expect(
        topupService.completeCheckoutTopup({
          tenantId,
          orderReference: walletTopupRef,
          amount: 2500,
        }),
      ).rejects.toThrow('A tenant member is required to credit the wallet');
      expect(walletService.credit).not.toHaveBeenCalled();
    });

    it('credits wallet once for a successful checkout payment', async () => {
      const { topupService, walletService, nombaApi } = createTopupService({
        nombaVerify: jest.fn().mockResolvedValue({ status: 'success', amount: 2500 }),
      });

      const result = await topupService.completeCheckoutTopup({
        tenantId,
        orderReference: walletTopupRef,
        amount: 2500,
        initiatedByMemberId: actorMemberId,
      });

      expect(result).toEqual({ received: true, credited: true });
      expect(nombaApi.verifyTransaction).toHaveBeenCalledWith(walletTopupRef);
      expect(walletService.credit).toHaveBeenCalled();
    });

    it('is idempotent when reference already exists', async () => {
      const { topupService, walletService, nombaApi, txRepo } = createTopupService();
      txRepo.findOne.mockResolvedValue({ id: 'tx-1', reference: walletTopupRef });

      const result = await topupService.completeCheckoutTopup({
        tenantId,
        orderReference: walletTopupRef,
        amount: 2500,
      });

      expect(result).toEqual({ received: true, credited: false });
      expect(nombaApi.verifyTransaction).not.toHaveBeenCalled();
      expect(walletService.credit).not.toHaveBeenCalled();
    });

    it('rejects references that do not match the tenant', async () => {
      const { topupService, nombaApi, walletService } = createTopupService();

      const result = await topupService.completeCheckoutTopup({
        tenantId,
        orderReference: 'wt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa_ref1',
        amount: 2500,
      });

      expect(result).toEqual({ received: true, credited: false });
      expect(nombaApi.verifyTransaction).not.toHaveBeenCalled();
      expect(walletService.credit).not.toHaveBeenCalled();
    });

    it('returns credited false for pending checkout without throwing', async () => {
      const { topupService, walletService, nombaApi } = createTopupService({
        nombaVerify: jest.fn().mockResolvedValue({ status: 'pending', amount: 2500 }),
      });

      const result = await topupService.completeCheckoutTopup({
        tenantId,
        orderReference: walletTopupRef,
        amount: 2500,
      });

      expect(result).toEqual({ received: true, credited: false, retryable: true });
      expect(nombaApi.verifyTransaction).toHaveBeenCalledWith(walletTopupRef);
      expect(walletService.credit).not.toHaveBeenCalled();
    });

    it('returns credited false for pending Monnify checkout', async () => {
      const monnifyRef = `wm_${tenantId.replace(/-/g, '')}_abc123`;
      const { topupService, walletService, monnifyApi } = createTopupService({
        monnifyVerify: jest.fn().mockResolvedValue({ paid: false, amount: 2500, currency: 'NGN' }),
      });

      const result = await topupService.completeCheckoutTopup(
        { tenantId, orderReference: monnifyRef, amount: 2500 },
        PaymentProvider.MONNIFY,
      );

      expect(result).toEqual({ received: true, credited: false, retryable: true });
      expect(monnifyApi.verifyTransaction).toHaveBeenCalledWith(monnifyRef);
      expect(walletService.credit).not.toHaveBeenCalled();
    });

    it('persists Monnify card token after successful card wallet credit', async () => {
      const monnifyRef = `wm_${tenantId.replace(/-/g, '')}_abc123`;
      const { topupService, walletService, subscriptionRepo, subscription } = createTopupService({
        monnifyVerify: jest.fn().mockResolvedValue({
          paid: true,
          amount: 2500,
          currency: 'NGN',
          cardToken: 'MNFY_STORED',
          customerEmail: 'card@test.com',
          cardLastFour: '4242',
          cardBrand: 'visa',
        }),
      });

      const result = await topupService.completeCheckoutTopup(
        { tenantId, orderReference: monnifyRef, amount: 2500, initiatedByMemberId: actorMemberId },
        PaymentProvider.MONNIFY,
      );

      expect(result).toEqual({ received: true, credited: true });
      expect(walletService.credit).toHaveBeenCalled();
      expect(subscriptionRepo.save).toHaveBeenCalled();
      expect(subscription.usageMetrics).toEqual(
        expect.objectContaining({
          monnifyWalletCardToken: 'MNFY_STORED',
          monnifyWalletCardEmail: 'card@test.com',
        }),
      );
    });

    it('credits Bachs top-up using webhook amount when payment summary omits amount', async () => {
      const { topupService, walletService, bachsApi } = createTopupService({
        bachsFindPayment: jest.fn().mockResolvedValue({ status: 'succeeded', amount: 0 }),
      });

      const result = await topupService.completeCheckoutTopup(
        {
          tenantId,
          orderReference: bachsWalletTopupRef,
          amount: 2500,
          initiatedByMemberId: actorMemberId,
        },
        PaymentProvider.BACHS,
      );

      expect(result).toEqual({ received: true, credited: true });
      expect(bachsApi.findPaymentByReference).toHaveBeenCalledWith(bachsWalletTopupRef);
      expect(walletService.credit).toHaveBeenCalledWith(
        tenantId,
        2500,
        'DEPOSIT',
        bachsWalletTopupRef,
        expect.any(String),
        expect.anything(),
        expect.objectContaining({ actorMemberId }),
      );
    });
  });

  describe('Bachs checkout', () => {
    const originalBachsKey = process.env.BACHS_SECRET_KEY;

    beforeEach(() => {
      process.env.NG_REWARDS_DEPOSIT_PROVIDER = 'bachs';
      process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
      process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN = 'prod_ngn_wallet';
    });

    afterEach(() => {
      if (originalBachsKey === undefined) {
        delete process.env.BACHS_SECRET_KEY;
      } else {
        process.env.BACHS_SECRET_KEY = originalBachsKey;
      }
    });

    it('creates Bachs checkout with wallet_topup billing meta and ad-hoc amount', async () => {
      const { topupService, bachsApi } = createTopupService();

      const result = await topupService.createTopupCheckout(tenantId, 2500, actorMemberId);

      expect(result.checkoutUrl).toBe('https://checkout.bachs.io/test');
      expect(bachsApi.createWalletTopupCheckout).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 2500,
          currency: 'NGN',
          customerEmail: 'billing@test.com',
          metadata: expect.objectContaining({
            tenantId,
            billingType: 'wallet_topup',
            expectedAmount: '2500',
            initiatedByMemberId: actorMemberId,
          }),
        }),
      );
      const reference = bachsApi.createWalletTopupCheckout.mock.calls[0][0].reference;
      expect(reference).toMatch(new RegExp(`^wb_${tenantId.replace(/-/g, '')}_`));
    });

    it('charges saved Bachs card for manual top-up when card is on file', async () => {
      const { topupService, bachsApi, walletService } = createTopupService({
        usageMetrics: {
          bachsCustomerId: 'cust_saved',
          bachsPaymentMethodId: 'pm_saved_card',
        },
      });
      bachsApi.findPaymentByReference.mockResolvedValue({ status: 'succeeded', amount: 5000 });

      await topupService.manualTopup(tenantId, 5000, actorMemberId);

      expect(bachsApi.createCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          customerId: 'cust_saved',
          paymentMethodId: 'pm_saved_card',
          amount: 5000,
        }),
      );
      expect(walletService.credit).toHaveBeenCalled();
    });

    it('prefers Bachs wallet card over a stale Monnify token', async () => {
      process.env.NG_REWARDS_DEPOSIT_PROVIDER = 'bachs';
      process.env.BACHS_SECRET_KEY = 'sk_sandbox_test';
      process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN = 'prod_ngn';
      const { topupService, bachsApi, monnifyApi } = createTopupService({
        usageMetrics: {
          monnifyWalletCardToken: 'MNFY_STALE',
          bachsCustomerId: 'cust_saved',
          bachsPaymentMethodId: 'pm_saved_card',
        },
      });
      bachsApi.findPaymentByReference.mockResolvedValue({ status: 'succeeded', amount: 5000 });

      await topupService.manualTopup(tenantId, 5000, actorMemberId);

      expect(bachsApi.createCharge).toHaveBeenCalled();
      expect(monnifyApi.chargeCardToken).not.toHaveBeenCalled();
    });
  });

  describe('Monnify saved-card paths', () => {
    const originalNgProvider = process.env.NG_PAYROLL_PROVIDER;

    beforeEach(() => {
      process.env.NG_PAYROLL_PROVIDER = 'monnify';
      process.env.MONNIFY_API_KEY = 'key';
      process.env.MONNIFY_SECRET_KEY = 'secret';
      process.env.MONNIFY_CONTRACT_CODE = 'contract';
    });

    afterEach(() => {
      process.env.NG_PAYROLL_PROVIDER = originalNgProvider;
    });

    it('charges Monnify card token for manual top-up when token is on file', async () => {
      const { topupService, monnifyApi, walletService, nombaApi } = createTopupService({
        usageMetrics: {
          monnifyWalletCardToken: 'MNFY_TOKEN_1',
          monnifyWalletCardEmail: 'billing@test.com',
        },
        monnifyVerify: jest.fn().mockResolvedValue({ paid: true, amount: 5000, currency: 'NGN' }),
      });

      await topupService.manualTopup(tenantId, 5000, actorMemberId);

      expect(monnifyApi.chargeCardToken).toHaveBeenCalledWith(
        expect.objectContaining({
          cardToken: 'MNFY_TOKEN_1',
          amount: 5000,
          customerEmail: 'billing@test.com',
        }),
      );
      expect(nombaApi.chargeTokenizedCard).not.toHaveBeenCalled();
      expect(walletService.credit).toHaveBeenCalled();
    });

    it('rejects Monnify manual top-up when no card token is stored', async () => {
      const { topupService, monnifyApi } = createTopupService({
        paymentMethodId: 'tok-1',
      });

      await expect(topupService.manualTopup(tenantId, 5000, actorMemberId)).rejects.toThrow(
        WALLET_NO_BILLING_CARD,
      );
      expect(monnifyApi.chargeCardToken).not.toHaveBeenCalled();
    });

    it('runs auto-topup via Monnify when card token is on file', async () => {
      const { topupService, monnifyApi, nombaApi } = createTopupService({
        wallet: {
          autoTopupEnabled: true,
          autoTopupThreshold: 1000,
          autoTopupAmount: 5000,
          balanceAmount: 500,
        },
        usageMetrics: {
          monnifyWalletCardToken: 'MNFY_TOKEN_1',
          monnifyWalletCardEmail: 'billing@test.com',
        },
        monnifyVerify: jest.fn().mockResolvedValue({ paid: true, amount: 5000, currency: 'NGN' }),
      });

      await topupService.maybeAutoTopupAfterDebit(tenantId, actorMemberId);

      expect(monnifyApi.chargeCardToken).toHaveBeenCalled();
      expect(nombaApi.chargeTokenizedCard).not.toHaveBeenCalled();
    });
  });
});
