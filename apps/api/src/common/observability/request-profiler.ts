import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFileSync } from 'node:fs';

import { Logger } from '@nestjs/common';
import { config as loadDotenv } from 'dotenv';
import type { NextFunction, Request, Response } from 'express';
import type { Logger as TypeOrmLogger } from 'typeorm';

// The flag is read when this module loads, which can be before the app reads `.env`.
loadDotenv();

/**
 * Opt-in profiling (REQUEST_PROFILING=true): per-route latency percentiles and database round
 * trips per request. The report goes to REQUEST_PROFILING_FILE every few seconds when set, and
 * to the log once a minute otherwise. Never enable in production.
 */
export const REQUEST_PROFILING_ENABLED = process.env.REQUEST_PROFILING === 'true';

const logger = new Logger('RequestProfiler');
/** Samples kept per route (the newest half survives a trim) and distinct statements tracked. */
const MAX_SAMPLES_PER_ROUTE = 5000;
const MAX_TRACKED_STATEMENTS = 500;

type Store = { queries: number; statements: string[] };
const storage = new AsyncLocalStorage<Store>();

type RouteStats = { durations: number[]; queries: number[]; statuses: Record<number, number> };
const routes = new Map<string, RouteStats>();
const statementCounts = new Map<string, number>();

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').replace(/\$\d+/g, '$n').slice(0, 160);
}

export const profilingLogger: TypeOrmLogger = {
  logQuery(query: string) {
    const store = storage.getStore();
    if (!store) return;
    store.queries += 1;
    store.statements.push(normalizeSql(query));
  },
  logQueryError(error: string | Error, query: string) {
    logger.error(`Query failed: ${typeof error === 'string' ? error : error.message}`, query);
  },
  logQuerySlow(time: number, query: string) {
    logger.warn(`Slow query (${time} ms): ${normalizeSql(query)}`);
  },
  logSchemaBuild() {},
  logMigration() {},
  log() {},
};

export function requestProfilerMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  const store: Store = { queries: 0, statements: [] };
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const route = `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`;
    const stats = routes.get(route) ?? { durations: [], queries: [], statuses: {} };
    if (stats.durations.length >= MAX_SAMPLES_PER_ROUTE) {
      stats.durations.splice(0, MAX_SAMPLES_PER_ROUTE / 2);
      stats.queries.splice(0, MAX_SAMPLES_PER_ROUTE / 2);
    }
    stats.durations.push(ms);
    stats.queries.push(store.queries);
    stats.statuses[res.statusCode] = (stats.statuses[res.statusCode] ?? 0) + 1;
    routes.set(route, stats);
    for (const statement of store.statements) {
      const seen = statementCounts.get(statement);
      if (seen === undefined && statementCounts.size >= MAX_TRACKED_STATEMENTS) continue;
      statementCounts.set(statement, (seen ?? 0) + 1);
    }
  });
  storage.run(store, () => next());
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

export function renderProfileReport(): string {
  const lines = ['route | n | p50 ms | p95 ms | max ms | queries/req (avg, max) | statuses'];
  const rows = [...routes.entries()].sort(
    (a, b) =>
      b[1].durations.length * avg(b[1].durations) - a[1].durations.length * avg(a[1].durations),
  );
  for (const [route, s] of rows) {
    const sorted = [...s.durations].sort((a, b) => a - b);
    lines.push(
      `${route} | ${sorted.length} | ${percentile(sorted, 0.5).toFixed(1)} | ${percentile(sorted, 0.95).toFixed(1)} | ${sorted[sorted.length - 1].toFixed(1)} | ${avg(s.queries).toFixed(1)}, ${Math.max(...s.queries)} | ${JSON.stringify(s.statuses)}`,
    );
  }
  lines.push('', 'most frequent statements (count | sql)');
  for (const [sql, count] of [...statementCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)) {
    lines.push(`${count} | ${sql}`);
  }
  return lines.join('\n');
}

function avg(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);
}

/** Rewrites the report file every few seconds, or logs it every minute when no file is set. */
export function startProfileReportWriter(): void {
  const file = process.env.REQUEST_PROFILING_FILE;
  if (!file) {
    setInterval(() => logger.log(`\n${renderProfileReport()}`), 60_000).unref();
    return;
  }
  setInterval(() => {
    try {
      writeFileSync(file, `${renderProfileReport()}\n`);
    } catch {
      // profiling output is best effort
    }
  }, 3000).unref();
}

/** Clears collected samples; used by tests. */
export function resetProfile(): void {
  routes.clear();
  statementCounts.clear();
}
