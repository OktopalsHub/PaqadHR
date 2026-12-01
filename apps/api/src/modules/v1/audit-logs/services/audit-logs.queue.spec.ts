import { AuditLogsService } from './audit-logs.service';

describe('AuditLogsService durability', () => {
  const original = process.env.NODE_ENV;
  beforeAll(() => {
    process.env.NODE_ENV = 'production';
  });
  afterAll(() => {
    process.env.NODE_ENV = original;
  });

  const entry = (n: number) =>
    ({ action: 'CREATE', description: `e${n}`, severity: 'LOW', status: 'SUCCESS' }) as never;

  function build(save: jest.Mock) {
    const repo = { create: jest.fn((v) => v), save };
    const service = new AuditLogsService(repo as never);
    return service as unknown as {
      queueAuditLog(e: unknown): Promise<void>;
      drainQueue(): Promise<void>;
      queue: unknown[];
    };
  }

  it('writes the entry before returning, leaving nothing in memory', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const service = build(save);
    await service.queueAuditLog(entry(1));
    expect(save).toHaveBeenCalledTimes(1);
    expect(service.queue).toHaveLength(0);
  });

  it('keeps an entry for retry when the write fails, and writes it on the next drain', async () => {
    const save = jest.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    const service = build(save);
    await service.queueAuditLog(entry(1));
    expect(service.queue).toHaveLength(1);
    await service.drainQueue();
    expect(service.queue).toHaveLength(0);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('drains everything queued during an outage in one pass, not 25 per tick', async () => {
    const save = jest.fn().mockRejectedValue(new Error('db down'));
    const service = build(save);
    for (let i = 0; i < 60; i++) await service.queueAuditLog(entry(i));
    expect(service.queue).toHaveLength(60);
    save.mockReset().mockResolvedValue(undefined);
    await service.drainQueue();
    expect(service.queue).toHaveLength(0);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('gives up on an entry after repeated failures instead of retrying forever', async () => {
    const save = jest.fn().mockRejectedValue(new Error('poison'));
    const service = build(save);
    await service.queueAuditLog(entry(1));
    for (let i = 0; i < 6; i++) await service.drainQueue();
    expect(service.queue).toHaveLength(0);
  });

  it('parks a failed write in the durable pending table instead of memory', async () => {
    const repo = { create: jest.fn((v) => v), save: jest.fn().mockRejectedValue(new Error('x')) };
    const pending = { create: jest.fn((v) => v), save: jest.fn().mockResolvedValue(undefined) };
    const service = new AuditLogsService(repo as never, pending as never) as unknown as {
      queueAuditLog(e: unknown): Promise<void>;
      queue: unknown[];
    };
    await service.queueAuditLog(entry(1));
    expect(pending.save).toHaveBeenCalledTimes(1);
    expect(service.queue).toHaveLength(0);
  });

  it('falls back to memory when the pending table write also fails', async () => {
    const repo = { create: jest.fn((v) => v), save: jest.fn().mockRejectedValue(new Error('x')) };
    const pending = {
      create: jest.fn((v) => v),
      save: jest.fn().mockRejectedValue(new Error('y')),
    };
    const service = new AuditLogsService(repo as never, pending as never) as unknown as {
      queueAuditLog(e: unknown): Promise<void>;
      queue: unknown[];
    };
    await service.queueAuditLog(entry(1));
    expect(service.queue).toHaveLength(1);
  });

  it('redacts secrets before parking an entry in the pending table', async () => {
    const repo = { create: jest.fn((v) => v), save: jest.fn().mockRejectedValue(new Error('x')) };
    const pending = { create: jest.fn((v) => v), save: jest.fn().mockResolvedValue(undefined) };
    const service = new AuditLogsService(repo as never, pending as never) as unknown as {
      queueAuditLog(e: unknown): Promise<void>;
    };
    await service.queueAuditLog({
      ...(entry(1) as object),
      metadata: { password: 'hunter2', note: 'ok' },
    });
    const parked = pending.create.mock.calls[0][0].payload.metadata;
    expect(JSON.stringify(parked)).not.toContain('hunter2');
    expect(parked.note).toBe('ok');
  });

  it('isolates one bad pending entry and drops it after repeated failures', async () => {
    const good = { id: 'good', attempts: 0, payload: entry(1) };
    const bad = { id: 'bad', attempts: 4, payload: entry(2) };
    const auditSave = jest.fn(async (e: { description?: string }) => {
      if (e.description === 'e2') throw new Error('invalid');
    });
    const pendingRepoInTx = {
      createQueryBuilder: () => {
        let id = '';
        const qb: Record<string, unknown> = {};
        for (const m of ['setLock', 'setOnLocked']) qb[m] = () => qb;
        qb.where = (_sql: string, params: { id: string }) => {
          id = params.id;
          return qb;
        };
        qb.getOne = async () => [good, bad].find((row) => row.id === id) ?? null;
        return qb;
      },
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const manager = {
      getRepository: (entity: { name: string }) =>
        entity.name === 'AuditLog' ? { save: auditSave } : pendingRepoInTx,
      transaction: async (cb: (m: unknown) => unknown) => cb(manager),
    };
    const pending = {
      manager,
      find: jest.fn().mockResolvedValue([good, bad]),
      delete: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const repo = { create: jest.fn((v) => v), save: jest.fn() };
    const service = new AuditLogsService(repo as never, pending as never) as unknown as {
      drainPendingIndividually(): Promise<void>;
    };

    await service.drainPendingIndividually();

    expect(pendingRepoInTx.delete).toHaveBeenCalledWith('good');
    expect(pending.delete).toHaveBeenCalledWith('bad');
  });
});
