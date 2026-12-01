import {
  parseNotifyPayload,
  serializeForNotify,
  SSE_NOTIFY_CHANNEL,
  SSENotificationService,
} from './sse-notification.service';

const base = {
  id: 'n1',
  type: 'INFO',
  title: 'T',
  message: 'hello',
  recipientId: 'u1',
  timestamp: new Date('2026-01-01T00:00:00Z'),
};

describe('SSENotificationService', () => {
  it('round-trips a notification through the NOTIFY payload with a real Date', () => {
    const parsed = parseNotifyPayload(serializeForNotify(base));
    expect(parsed?.timestamp).toBeInstanceOf(Date);
    expect(parsed).toMatchObject({ id: 'n1', recipientId: 'u1', message: 'hello' });
    expect(parseNotifyPayload('not json')).toBeNull();
  });

  it('keeps oversized payloads under the Postgres NOTIFY limit', () => {
    const big = { ...base, metadata: { blob: 'x'.repeat(20000) }, message: 'm'.repeat(20000) };
    const payload = serializeForNotify(big);
    expect(Buffer.byteLength(payload)).toBeLessThan(8000);
    expect(parseNotifyPayload(payload)?.id).toBe('n1');
  });

  it('delivers locally when no database listener is connected', async () => {
    const service = new SSENotificationService(undefined);
    service.registerConnection('c1', 'u1', 't1');
    const received: string[] = [];
    service.getNotificationStream('c1').subscribe((m) => received.push(m));
    service.sendToUser('u1', { id: 'n1', type: 'INFO', title: 'T', message: 'hi' });
    service.sendToUser('u2', { id: 'n2', type: 'INFO', title: 'T', message: 'other' });
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('"id":"n1"');
    await service.onModuleDestroy();
  });

  it('publishes through pg_notify once listening, without delivering locally twice', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const service = new SSENotificationService({ query } as never);
    (service as unknown as { listening: boolean }).listening = true;
    service.registerConnection('c1', 'u1');
    const received: string[] = [];
    service.getNotificationStream('c1').subscribe((m) => received.push(m));
    service.sendToUser('u1', { id: 'n1', type: 'INFO', title: 'T', message: 'hi' });
    expect(query).toHaveBeenCalledWith('SELECT pg_notify($1, $2)', [
      SSE_NOTIFY_CHANNEL,
      expect.stringContaining('"id":"n1"'),
    ]);
    expect(received).toHaveLength(0);
    await service.onModuleDestroy();
  });

  it('falls back to local delivery when pg_notify fails', async () => {
    const query = jest.fn().mockRejectedValue(new Error('db down'));
    const service = new SSENotificationService({ query } as never);
    (service as unknown as { listening: boolean }).listening = true;
    service.registerConnection('c1', 'u1');
    const received: string[] = [];
    service.getNotificationStream('c1').subscribe((m) => received.push(m));
    service.sendToUser('u1', { id: 'n1', type: 'INFO', title: 'T', message: 'hi' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(received).toHaveLength(1);
    await service.onModuleDestroy();
  });
});
