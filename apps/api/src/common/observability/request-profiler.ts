import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFileSync } from 'node:fs';

import type { NextFunction, Request, Response } from 'express';
import type { Logger as TypeOrmLogger } from 'typeorm';

/**
 * Opt-in profiling (REQUEST_PROFILING=true): per-route latency percentiles and database round
 * trips per request, printed periodically and on shutdown. Never enable in production.
 */
export const REQUEST_PROFILING_ENABLED = process.env.REQUEST_PROFILING === 'true';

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
  logQueryError() {},
  logQuerySlow() {},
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
    stats.durations.push(ms);
    stats.queries.push(store.queries);
    stats.statuses[res.statusCode] = (stats.statuses[res.statusCode] ?? 0) + 1;
    routes.set(route, stats);
    for (const statement of store.statements) {
      statementCounts.set(statement, (statementCounts.get(statement) ?? 0) + 1);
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

/** Rewrites the report file every few seconds so it is readable while the app is running. */
export function startProfileReportWriter(): void {
  const file = process.env.REQUEST_PROFILING_FILE;
  if (!file) return;
  setInterval(() => {
    try {
      writeFileSync(file, `${renderProfileReport()}\n`);
    } catch {
      // profiling output is best effort
    }
  }, 3000).unref();
}
