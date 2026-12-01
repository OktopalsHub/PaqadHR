import { SSENotificationService } from '../modules/v1/notifications/services/sse-notification.service';
import { createPgDataSource, PG_TEST_URL } from './pg-harness';

const describePg = PG_TEST_URL ? describe : describe.skip;

describePg('SSE fan-out across instances (Postgres)', () => {
  jest.setTimeout(180_000);

  it('delivers an event raised on instance A to a connection held by instance B', async () => {
    const dataSource = await createPgDataSource();
    const { ENVIRONMENT } = await import('../common/config/env.config');
    ENVIRONMENT.DB.URL = PG_TEST_URL as string;
    const a = new SSENotificationService(dataSource);
    const b = new SSENotificationService(dataSource);
    try {
      await a.onModuleInit();
      await b.onModuleInit();
      b.registerConnection('conn-b', 'user-1', 'tenant-1');
      const received: string[] = [];
      b.getNotificationStream('conn-b').subscribe((m) => received.push(m));

      a.sendToUser('user-1', { id: 'n1', type: 'INFO', title: 'T', message: 'cross-instance' });

      for (let i = 0; i < 50 && received.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(received).toHaveLength(1);
      expect(received[0]).toContain('cross-instance');
    } finally {
      await a.onModuleDestroy();
      await b.onModuleDestroy();
      await dataSource.destroy();
    }
  });
});
