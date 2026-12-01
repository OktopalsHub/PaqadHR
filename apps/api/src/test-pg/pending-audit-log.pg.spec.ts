import { AuditLog } from '../modules/v1/audit-logs/entities/audit-log.entity';
import { PendingAuditLog } from '../modules/v1/audit-logs/entities/pending-audit-log.entity';
import { AuditLogsService } from '../modules/v1/audit-logs/services/audit-logs.service';
import { createPgDataSource, PG_TEST_URL } from './pg-harness';

const describePg = PG_TEST_URL ? describe : describe.skip;

describePg('pending audit logs (Postgres)', () => {
  jest.setTimeout(180_000);

  it('moves parked entries into audit_logs, redacted, exactly once across two drainers', async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const dataSource = await createPgDataSource();
    try {
      const pending = dataSource.getRepository(PendingAuditLog);
      for (let i = 0; i < 5; i++) {
        await pending.save(
          pending.create({
            payload: {
              action: 'CREATE',
              description: `e${i}`,
              severity: 'LOW',
              status: 'SUCCESS',
              metadata: { token: 'secret-value', keep: i },
            } as never,
          }),
        );
      }
      const a = new AuditLogsService(dataSource.getRepository(AuditLog), pending);
      const b = new AuditLogsService(dataSource.getRepository(AuditLog), pending);
      await Promise.all([
        (a as unknown as { drainQueue(): Promise<void> }).drainQueue(),
        (b as unknown as { drainQueue(): Promise<void> }).drainQueue(),
      ]);
      const logs = await dataSource.getRepository(AuditLog).find();
      expect(logs).toHaveLength(5);
      expect(logs.every((l) => (l.metadata as { token: string }).token === '[REDACTED]')).toBe(
        true,
      );
      expect(await pending.count()).toBe(0);
    } finally {
      process.env.NODE_ENV = original;
      await dataSource.destroy();
    }
  });
});
