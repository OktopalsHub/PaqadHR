import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { CreateAuditLogPayload } from '../../../../common/interfaces/create-audit-log-payload.interface';
import { AuditLog } from '../entities/audit-log.entity';
import { PendingAuditLog } from '../entities/pending-audit-log.entity';
import { redactAuditMetadata } from '../utils/redact-audit-metadata';

const MAX_QUEUE_SIZE = 10_000;
const MAX_ATTEMPTS = 5;
const PENDING_BATCH = 100;
/** A parked entry that still cannot be written after this many tries is dropped and logged. */
const MAX_PENDING_ATTEMPTS = 5;

@Injectable()
export class AuditLogsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuditLogsService.name);
  private readonly queue: CreateAuditLogPayload[] = [];
  private drainTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;
  private readonly attempts = new WeakMap<object, number>();

  public static readonly testLogs: CreateAuditLogPayload[] = [];

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepository: Repository<AuditLog>,
    @Optional()
    @InjectRepository(PendingAuditLog)
    private readonly pendingRepository?: Repository<PendingAuditLog>,
  ) {}

  async onModuleInit(): Promise<void> {
    this.drainTimer = setInterval(() => {
      void this.drainQueue();
    }, 250);
  }

  async queueAuditLog(payload: CreateAuditLogPayload): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      AuditLogsService.testLogs.push(payload);
      return;
    }
    // Written before the caller continues, so a crash right after an action cannot lose its
    // audit record. Only a failed write falls back to the in-memory retry queue.
    try {
      await this.auditLogRepository.save(this.toEntity(payload));
    } catch (error) {
      this.logger.error(
        `Failed to persist audit log, queued for retry: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.park(payload);
    }
  }

  /** Durable fallback first (survives a crash); memory only if that write fails too. */
  private async park(payload: CreateAuditLogPayload): Promise<void> {
    if (this.pendingRepository) {
      try {
        // Redacted here too: a failed insert must not leave raw secrets in the fallback table.
        const safe = { ...payload, metadata: redactAuditMetadata(payload.metadata) };
        await this.pendingRepository.save(this.pendingRepository.create({ payload: safe }));
        return;
      } catch {
        // fall through to the in-memory queue
      }
    }
    this.enqueue(payload);
  }

  private async drainPending(): Promise<void> {
    if (!this.pendingRepository) return;
    try {
      await this.drainPendingBatch();
    } catch (error) {
      // One bad entry rolls the whole batch back, so retry the rows one at a time.
      this.logger.warn(
        `Pending audit batch failed, retrying entries individually: ${error instanceof Error ? error.message : String(error)}`,
      );
      await this.drainPendingIndividually();
    }
  }

  private async drainPendingBatch(): Promise<void> {
    const pending = this.pendingRepository;
    if (!pending) return;
    await pending.manager.transaction(async (manager) => {
      const rows = await manager
        .getRepository(PendingAuditLog)
        .createQueryBuilder('p')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .orderBy('p.created_at', 'ASC')
        .limit(PENDING_BATCH)
        .getMany();
      if (rows.length === 0) return;
      await manager.getRepository(AuditLog).save(rows.map((row) => this.toEntity(row.payload)));
      await manager.getRepository(PendingAuditLog).delete(rows.map((row) => row.id));
    });
  }

  private async drainPendingIndividually(): Promise<void> {
    const pending = this.pendingRepository;
    if (!pending) return;
    const rows = await pending.find({ order: { createdAt: 'ASC' }, take: PENDING_BATCH });
    for (const row of rows) {
      try {
        await pending.manager.transaction(async (manager) => {
          const locked = await manager
            .getRepository(PendingAuditLog)
            .createQueryBuilder('p')
            .setLock('pessimistic_write')
            .setOnLocked('skip_locked')
            .where('p.id = :id', { id: row.id })
            .getOne();
          if (!locked) return;
          await manager.getRepository(AuditLog).save(this.toEntity(locked.payload));
          await manager.getRepository(PendingAuditLog).delete(locked.id);
        });
      } catch (error) {
        const attempts = row.attempts + 1;
        if (attempts >= MAX_PENDING_ATTEMPTS) {
          this.logger.error(
            `Dropping pending audit entry ${row.id} after ${attempts} failed attempts: ${error instanceof Error ? error.message : String(error)}`,
          );
          await pending.delete(row.id).catch(() => undefined);
        } else {
          await pending.update(row.id, { attempts }).catch(() => undefined);
        }
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.drainTimer) {
      clearInterval(this.drainTimer);
      this.drainTimer = null;
    }
    await this.drainQueue();
  }

  private toEntity(entry: CreateAuditLogPayload): AuditLog {
    return this.auditLogRepository.create({
      action: entry.action,
      description: entry.description,
      severity: entry.severity,
      status: entry.status,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      tenantId: entry.tenantId ?? null,
      userId: entry.userId ?? null,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
      metadata: redactAuditMetadata(entry.metadata),
    });
  }

  private enqueue(entry: CreateAuditLogPayload): void {
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
      this.logger.warn('audit log queue is full; dropped the oldest entry');
    }
    this.queue.push(entry);
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      await this.drainPending().catch((error: unknown) =>
        this.logger.error(
          `Failed to drain pending audit logs: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, 25);
        try {
          const entities = batch.map((entry) => this.toEntity(entry));

          await this.auditLogRepository.save(entities);
        } catch (error) {
          this.requeueFailed(batch);
          this.logger.error(
            `Failed to persist audit log batch: ${error instanceof Error ? error.message : String(error)}`,
          );
          return;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private requeueFailed(batch: Array<CreateAuditLogPayload>): void {
    const keep = batch.filter((entry) => {
      const attempts = (this.attempts.get(entry) ?? 0) + 1;
      this.attempts.set(entry, attempts);
      return attempts < MAX_ATTEMPTS;
    });
    this.queue.unshift(...keep);
    if (keep.length < batch.length) {
      this.logger.error(
        `Dropped ${batch.length - keep.length} audit log entries after repeated failures`,
      );
    }
  }
}
