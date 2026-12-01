import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { RateLimitConfig } from '../interfaces/rate-limit-config.interface';
import type { RateLimitResult } from '../interfaces/rate-limit-result.interface';
import { InMemoryCacheService } from './in-memory-cache.service';

const SUB_WINDOWS = 10;

class RateLimitStoreUnavailableError extends Error {
  constructor() {
    super('Rate limit store unavailable');
  }
}

export interface LockoutState {
  count: number;
  lockedUntil?: number;
}

@Injectable()
export class RateLimitService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RateLimitService.name);
  private readonly inMemoryRateLimitCache: InMemoryCacheService;
  private readonly inMemoryLockoutCache: InMemoryCacheService;

  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(@Optional() private readonly dataSource?: DataSource) {
    this.inMemoryRateLimitCache = new InMemoryCacheService({
      maxEntries: 5000,
      maxMemoryBytes: 10 * 1024 * 1024,
      defaultTtlMs: 15 * 60 * 1000,
      namespace: 'rate-limit',
      enforcePiiTtlCap: false,
    });
    this.inMemoryLockoutCache = new InMemoryCacheService({
      maxEntries: 2000,
      maxMemoryBytes: 5 * 1024 * 1024,
      defaultTtlMs: 30 * 60 * 1000,
      namespace: 'lockout',
      enforcePiiTtlCap: false,
    });
    this.logger.log(
      this.useDatabase()
        ? 'Rate limits and lockouts stored in Postgres (shared across instances); in-memory fallback if the database is unreachable'
        : 'Rate limits using in-memory LRU cache — requires a single instance',
    );
  }

  onModuleInit(): void {
    if (!this.useDatabase()) return;
    this.cleanupTimer = setInterval(() => void this.deleteExpired(), 5 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  private useDatabase(): boolean {
    return Boolean(this.dataSource) && process.env.NODE_ENV !== 'test';
  }

  private async deleteExpired(): Promise<void> {
    try {
      await this.dataSource?.query('DELETE FROM rate_limit_counters WHERE expires_at < now()');
      await this.dataSource?.query('DELETE FROM rate_limit_lockouts WHERE expires_at < now()');
    } catch (error) {
      this.logger.warn(
        `Rate limit cleanup failed: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  /**
   * Runs against Postgres when available. On a database error it falls back to this process's
   * memory, or, when `failClosed` is set, throws so the caller can deny the request.
   */
  private async withDatabase<T>(
    run: (dataSource: DataSource) => Promise<T>,
    fallback: () => T | Promise<T>,
    failClosed = false,
  ): Promise<T> {
    if (!this.useDatabase() || !this.dataSource) return fallback();
    try {
      return await run(this.dataSource);
    } catch (error) {
      this.logger.error(
        `Rate limit store unavailable${failClosed ? ', failing closed' : ', using in-memory fallback'}: ${error instanceof Error ? error.message : error}`,
      );
      if (failClosed) throw new RateLimitStoreUnavailableError();
      return fallback();
    }
  }

  private async incrementWindow(
    bucketKey: string,
    ttlMs: number,
    failClosed: boolean,
  ): Promise<{ count: number; resetTime: number }> {
    return this.withDatabase(
      async (dataSource) => {
        const [row] = await dataSource.query(
          `INSERT INTO rate_limit_counters (key, count, expires_at)
           VALUES ($1, 1, now() + ($2 || ' milliseconds')::interval)
           ON CONFLICT (key) DO UPDATE SET
             count = CASE WHEN rate_limit_counters.expires_at <= now() THEN 1 ELSE rate_limit_counters.count + 1 END,
             expires_at = CASE WHEN rate_limit_counters.expires_at <= now()
               THEN now() + ($2 || ' milliseconds')::interval ELSE rate_limit_counters.expires_at END
           RETURNING count, expires_at`,
          [`ratelimit:${bucketKey}`, String(ttlMs)],
        );
        return { count: Number(row.count), resetTime: new Date(row.expires_at).getTime() };
      },
      () => this.inMemoryRateLimitCache.incrWithTtl(`ratelimit:${bucketKey}`, ttlMs),
      failClosed,
    );
  }

  /** Counts for the given bucket keys, in order; missing or expired buckets count as 0. */
  private async readCounts(bucketKeys: string[], failClosed: boolean): Promise<number[]> {
    if (bucketKeys.length === 0) return [];
    return this.withDatabase(
      async (dataSource) => {
        const rows = (await dataSource.query(
          'SELECT key, count FROM rate_limit_counters WHERE key = ANY($1) AND expires_at > now()',
          [bucketKeys.map((key) => `ratelimit:${key}`)],
        )) as Array<{ key: string; count: string | number }>;
        const byKey = new Map(rows.map((row) => [row.key, Number(row.count)]));
        return bucketKeys.map((key) => byKey.get(`ratelimit:${key}`) ?? 0);
      },
      () =>
        bucketKeys.map(
          (key) =>
            this.inMemoryRateLimitCache.get<{ count: number }>(`ratelimit:${key}`)?.count ?? 0,
        ),
      failClosed,
    );
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.inMemoryRateLimitCache.onModuleDestroy();
    this.inMemoryLockoutCache.onModuleDestroy();
  }

  getInMemoryStats(): {
    rateLimit: ReturnType<InMemoryCacheService['getStats']>;
    lockout: ReturnType<InMemoryCacheService['getStats']>;
  } {
    return {
      rateLimit: this.inMemoryRateLimitCache.getStats(),
      lockout: this.inMemoryLockoutCache.getStats(),
    };
  }

  /**
   * Sliding-window limiter. A window is split into SUB_WINDOWS buckets and a request counts every
   * request (allowed or not) in the last window plus up to one bucket of extra history, so any
   * interval of `windowMs` holds at most `maxRequests` allowed requests; no fixed-window boundary
   * burst. Every rule in `config.rules` is enforced and each rule keeps its own buckets.
   *
   * Increment and read are separate statements, so requests racing across a bucket boundary can
   * briefly over-admit by the number of requests in flight at that instant.
   */
  async checkRateLimit(key: string, config: RateLimitConfig): Promise<RateLimitResult> {
    const now = Date.now();
    const rules = config.rules?.length ? config.rules : [{ windowMs: 60_000, maxRequests: 100 }];
    const failClosed = config.failClosed === true;

    let remaining = Number.POSITIVE_INFINITY;
    let resetTime = now + (rules[0].windowMs > 0 ? rules[0].windowMs : 60_000);
    let retryAfter: number | undefined;

    try {
      for (const [index, rule] of rules.entries()) {
        const windowMs = rule.windowMs > 0 ? rule.windowMs : 60_000;
        const maxRequests =
          Number.isFinite(rule.maxRequests) && rule.maxRequests >= 0 ? rule.maxRequests : 100;
        // Rule 0 keeps the original key prefix so existing limits are unaffected.
        const bucketKey = index === 0 ? key : `${key}:${index}`;
        const subMs = Math.max(1, Math.ceil(windowMs / SUB_WINDOWS));
        const span = Math.ceil(windowMs / subMs);
        const current = Math.floor(now / subMs);

        const own = await this.incrementWindow(
          `${bucketKey}:s${current}`,
          windowMs + 2 * subMs,
          failClosed,
        );
        const olderIndexes = Array.from({ length: span }, (_, i) => current - span + i);
        const older = await this.readCounts(
          olderIndexes.map((bucket) => `${bucketKey}:s${bucket}`),
          failClosed,
        );
        const total = own.count + older.reduce((sum, count) => sum + count, 0);

        remaining = Math.min(remaining, Math.max(0, maxRequests - total));
        if (total > maxRequests) {
          let excess = total - maxRequests;
          let freesAt = (current + span + 1) * subMs;
          for (const [i, count] of older.entries()) {
            excess -= count;
            if (excess <= 0) {
              freesAt = (olderIndexes[i] + span + 1) * subMs;
              break;
            }
          }
          retryAfter = Math.max(retryAfter ?? 0, Math.max(1, Math.ceil((freesAt - now) / 1000)));
        }
      }
    } catch (error) {
      if (error instanceof RateLimitStoreUnavailableError) {
        return { allowed: false, remaining: 0, resetTime: now + 5_000, retryAfter: 5 };
      }
      throw error;
    }

    if (retryAfter !== undefined) {
      return { allowed: false, remaining: 0, resetTime, retryAfter };
    }
    return { allowed: true, remaining, resetTime };
  }

  async clearRateLimit(key: string): Promise<void> {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^ratelimit:${escaped}(:\\d+)?:s\\d+$`);
    for (const stored of this.inMemoryRateLimitCache.keys()) {
      if (pattern.test(stored)) this.inMemoryRateLimitCache.delete(stored);
    }
    await this.withDatabase(
      (dataSource) =>
        dataSource.query('DELETE FROM rate_limit_counters WHERE key ~ $1', [pattern.source]),
      () => undefined,
    );
  }

  async getLockout(key: string): Promise<LockoutState | undefined> {
    return this.withDatabase(
      async (dataSource) => {
        const [row] = await dataSource.query(
          'SELECT count, (EXTRACT(EPOCH FROM (locked_until - now())) * 1000)::bigint AS locked_ms FROM rate_limit_lockouts WHERE key = $1 AND expires_at > now()',
          [`lockout:${key}`],
        );
        if (!row) return undefined;
        return {
          count: Number(row.count),
          ...(row.locked_ms !== null && row.locked_ms !== undefined
            ? { lockedUntil: Date.now() + Number(row.locked_ms) }
            : {}),
        };
      },
      () => this.inMemoryLockoutCache.get<LockoutState>(`lockout:${key}`),
      true,
    ).catch((error: unknown) => {
      if (!(error instanceof RateLimitStoreUnavailableError)) throw error;
      // Unknown lockout state: treat as locked briefly rather than let an attacker skip it.
      return { count: 0, lockedUntil: Date.now() + 5_000 };
    });
  }

  async recordLockoutFailure(
    key: string,
    maxAttempts: number,
    lockDurationMs: number,
  ): Promise<LockoutState> {
    return this.withDatabase(
      async (dataSource) => {
        const [row] = await dataSource.query(
          `INSERT INTO rate_limit_lockouts (key, count, locked_until, expires_at)
           VALUES ($1, 1,
             CASE WHEN 1 >= $2 THEN now() + ($3 || ' milliseconds')::interval END,
             now() + ($3 || ' milliseconds')::interval)
           ON CONFLICT (key) DO UPDATE SET
             count = CASE WHEN rate_limit_lockouts.expires_at <= now() THEN 1 ELSE rate_limit_lockouts.count + 1 END,
             locked_until = CASE
               WHEN rate_limit_lockouts.expires_at > now() AND rate_limit_lockouts.locked_until > now()
                 THEN rate_limit_lockouts.locked_until
               WHEN (CASE WHEN rate_limit_lockouts.expires_at <= now() THEN 1 ELSE rate_limit_lockouts.count + 1 END) >= $2
                 THEN now() + ($3 || ' milliseconds')::interval
               WHEN rate_limit_lockouts.expires_at <= now() THEN NULL
               ELSE rate_limit_lockouts.locked_until END,
             expires_at = CASE
               WHEN rate_limit_lockouts.expires_at > now() AND rate_limit_lockouts.locked_until > now()
                 THEN rate_limit_lockouts.expires_at
               ELSE now() + ($3 || ' milliseconds')::interval END
           RETURNING count, (EXTRACT(EPOCH FROM (locked_until - now())) * 1000)::bigint AS locked_ms`,
          [`lockout:${key}`, maxAttempts, String(lockDurationMs)],
        );
        return {
          count: Number(row.count),
          ...(row.locked_ms !== null && row.locked_ms !== undefined
            ? { lockedUntil: Date.now() + Number(row.locked_ms) }
            : {}),
        };
      },
      () => this.recordLockoutFailureInMemory(key, maxAttempts, lockDurationMs),
    );
  }

  private recordLockoutFailureInMemory(
    key: string,
    maxAttempts: number,
    lockDurationMs: number,
  ): LockoutState {
    const entry = this.inMemoryLockoutCache.get<LockoutState>(`lockout:${key}`) ?? { count: 0 };
    if (this.isLocked(entry)) {
      entry.count += 1;
      return entry;
    }
    entry.count += 1;
    if (entry.count >= maxAttempts) {
      entry.lockedUntil = Date.now() + lockDurationMs;
    }
    const ttlMs = entry.lockedUntil
      ? Math.max(entry.lockedUntil - Date.now(), lockDurationMs)
      : lockDurationMs;
    this.inMemoryLockoutCache.set(`lockout:${key}`, entry, ttlMs);
    return entry;
  }

  async clearLockout(key: string): Promise<void> {
    this.inMemoryLockoutCache.delete(`lockout:${key}`);
    await this.withDatabase(
      (dataSource) =>
        dataSource.query('DELETE FROM rate_limit_lockouts WHERE key = $1', [`lockout:${key}`]),
      () => undefined,
    );
  }

  isLocked(state: LockoutState | undefined): boolean {
    return Boolean(state?.lockedUntil && state.lockedUntil > Date.now());
  }
}
