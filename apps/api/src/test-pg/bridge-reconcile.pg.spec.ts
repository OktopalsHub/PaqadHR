import { randomUUID } from 'node:crypto';

import type { DataSource } from 'typeorm';

import { BridgeReconcileOps } from '../modules/v1/payroll/services/bridge-reconcile.ops';
import { WalletOperation } from '../modules/v1/wallets/entities/wallet-operation.entity';
import { createMigratedDataSource, PG_TEST_URL } from './pg-harness';

const maybe = PG_TEST_URL ? describe : describe.skip;

maybe('bank payout recovery query (real migrated Postgres)', () => {
  jest.setTimeout(240_000);
  let ds: DataSource;

  beforeAll(async () => {
    ds = await createMigratedDataSource();
  });
  afterAll(async () => {
    await ds?.destroy();
  });

  async function seedTenant() {
    const tenantId = randomUUID();
    const creatorId = randomUUID();
    await ds.query('INSERT INTO "user" (id, email) VALUES ($1, $2)', [
      creatorId,
      `${creatorId}@example.com`,
    ]);
    await ds.query(
      'INSERT INTO tenants (id, name, slug, invite_code, created_by) VALUES ($1, $2, $3, $4, $5)',
      [tenantId, 'Acme', `acme-${tenantId.slice(0, 8)}`, tenantId.slice(0, 6), creatorId],
    );
    return tenantId;
  }

  async function insertOperation(tenantId: string, kind: string, metadata: object) {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO wallet_operations
         (id, tenant_id, provider, kind, status, source_amount, source_currency, idempotency_key, metadata)
       VALUES ($1, $2, 'bridge', $3, 'completed', 10, 'USDC', $4, $5)`,
      [id, tenantId, kind, `key:${id}`, JSON.stringify(metadata)],
    );
    return id;
  }

  it('only retries completed bank transfers that never started a withdrawal', async () => {
    const tenantId = await seedTenant();
    const unstarted = await insertOperation(tenantId, 'transfer', {
      payoutMode: 'bank',
    });
    const started = await insertOperation(tenantId, 'transfer', {
      payoutMode: 'bank',
    });
    await insertOperation(tenantId, 'withdrawal', {
      parentOperationId: started,
    });

    const startBankWithdrawal = jest.fn().mockResolvedValue(undefined);
    const ops = new BridgeReconcileOps(
      {} as never,
      {} as never,
      {} as never,
      ds.getRepository(WalletOperation),
      {} as never,
      { startBankWithdrawal } as never,
      {} as never,
    );

    await ops.reconcilePendingTransfers();

    const recovered = startBankWithdrawal.mock.calls.map(([operation]) => operation.id);
    expect(recovered).toContain(unstarted);
    expect(recovered).not.toContain(started);
  });
});
