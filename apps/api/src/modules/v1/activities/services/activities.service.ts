import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FileUrlService } from 'src/common/services/file-url.service';
import { Repository } from 'typeorm';

import {
  type TenantActivityListItemDto,
  toTenantActivityListItem,
} from '../dto/tenant-activity-list-item.dto';
import { TenantActivity } from '../entities/tenant-activity.entity';
import type { CreateActivityPayload } from '../interfaces/create-activity-payload.interface';

export interface ListActivitiesQuery {
  page?: number;
  limit?: number;
  resourceType?: string;
  action?: string;
  resourceId?: string;
  /** When true, only return non-sensitive workspace-visible events. */
  mildOnly?: boolean;
  /** Filter activities by the actor who performed them. */
  actorMemberId?: string;
}

/** Actions omitted from the default workspace activity feed. */
export const DEFAULT_EXCLUDED_ACTIVITY_ACTIONS = [] as const;

/** Safe actions members may see on the dashboard feed. */
export const MEMBER_MILD_ACTIVITY_ACTIONS = [
  'shoutout.created',
  'leave.requested',
  'leave.approved',
  'leave.rejected',
  'invite.accepted',
  'points.assigned',
  'reward.redeemed',
] as const;

export interface TenantActivitiesListResult {
  items: TenantActivityListItemDto[];
  total: number;
  page: number;
  limit: number;
}

const MAX_QUEUE_SIZE = 10_000;
const MAX_ATTEMPTS = 5;

@Injectable()
export class ActivitiesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivitiesService.name);
  private readonly queue: CreateActivityPayload[] = [];
  private drainTimer: ReturnType<typeof setInterval> | null = null;
  private draining = false;
  private readonly attempts = new WeakMap<object, number>();

  public static readonly testLogs: CreateActivityPayload[] = [];

  constructor(
    @InjectRepository(TenantActivity)
    private readonly activityRepository: Repository<TenantActivity>,
    private readonly fileUrlService: FileUrlService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.drainTimer = setInterval(() => {
      void this.drainQueue();
    }, 250);
  }

  async queueActivity(payload: CreateActivityPayload): Promise<void> {
    const actorMemberId = payload.actorMemberId.trim();
    const entry = { ...payload, actorMemberId };
    if (process.env.NODE_ENV === 'test') {
      ActivitiesService.testLogs.push(entry);
      return;
    }
    // Saved before returning; only a failed write falls back to the in-memory retry queue.
    try {
      await this.activityRepository.save(this.toEntity(entry));
    } catch (error) {
      this.logger.error(
        `Failed to persist activity, queued for retry: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.enqueue(entry);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.drainTimer) {
      clearInterval(this.drainTimer);
      this.drainTimer = null;
    }
    await this.drainQueue();
  }

  async listForTenant(
    tenantId: string,
    query: ListActivitiesQuery = {},
  ): Promise<TenantActivitiesListResult> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));

    const qb = this.activityRepository
      .createQueryBuilder('activity')
      .leftJoinAndSelect('activity.actorMember', 'actorMember')
      .where('activity.tenantId = :tenantId', { tenantId })
      .orderBy('activity.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.resourceType) {
      qb.andWhere('activity.resourceType = :resourceType', {
        resourceType: query.resourceType,
      });
    }
    if (query.action) {
      qb.andWhere('activity.action = :action', { action: query.action });
    }
    if (query.resourceId) {
      qb.andWhere('activity.resourceId = :resourceId', { resourceId: query.resourceId });
    }

    if (query.mildOnly) {
      qb.andWhere('activity.action IN (:...mildActions)', {
        mildActions: [...MEMBER_MILD_ACTIVITY_ACTIONS],
      });
    } else if (DEFAULT_EXCLUDED_ACTIVITY_ACTIONS.length > 0) {
      qb.andWhere('activity.action NOT IN (:...excludedActions)', {
        excludedActions: [...DEFAULT_EXCLUDED_ACTIVITY_ACTIONS],
      });
    }

    if (query.actorMemberId) {
      qb.andWhere('activity.actorMemberId = :actorMemberId', {
        actorMemberId: query.actorMemberId,
      });
    }

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => toTenantActivityListItem(row, this.fileUrlService)),
      total,
      page,
      limit,
    };
  }

  async listForResource(
    tenantId: string,
    resourceType: string,
    resourceId: string,
    limit = 100,
  ): Promise<TenantActivity[]> {
    return this.activityRepository.find({
      where: { tenantId, resourceType, resourceId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  private toEntity(entry: CreateActivityPayload): TenantActivity {
    return this.activityRepository.create({
      tenantId: entry.tenantId,
      actorMemberId: entry.actorMemberId || null,
      action: entry.action,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      description: entry.description,
      status: entry.status ?? 'SUCCESS',
      severity: entry.severity ?? 'LOW',
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
      metadata: entry.metadata ?? null,
    });
  }

  private enqueue(entry: CreateActivityPayload): void {
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
      this.logger.warn('activity queue is full; dropped the oldest entry');
    }
    this.queue.push(entry);
  }

  private async drainQueue(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, 25);
        try {
          const entities = batch.map((entry) => this.toEntity(entry));

          await this.activityRepository.save(entities);
        } catch (error) {
          this.requeueFailed(batch);
          this.logger.error(
            `Failed to persist activity batch: ${error instanceof Error ? error.message : String(error)}`,
          );
          return;
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private requeueFailed(batch: Array<CreateActivityPayload>): void {
    const keep = batch.filter((entry) => {
      const attempts = (this.attempts.get(entry) ?? 0) + 1;
      this.attempts.set(entry, attempts);
      return attempts < MAX_ATTEMPTS;
    });
    this.queue.unshift(...keep);
    if (keep.length < batch.length) {
      this.logger.error(
        `Dropped ${batch.length - keep.length} activity entries after repeated failures`,
      );
    }
  }
}
