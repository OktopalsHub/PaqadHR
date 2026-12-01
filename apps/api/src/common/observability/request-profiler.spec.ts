import { EventEmitter } from 'node:events';

import {
  profilingLogger,
  renderProfileReport,
  requestProfilerMiddleware,
  resetProfile,
} from './request-profiler';

function request(route: string, statusCode: number, queries: string[]): Promise<void> {
  const req = { method: 'GET', baseUrl: '', route: { path: route }, path: route };
  const res = Object.assign(new EventEmitter(), { statusCode });
  return new Promise((resolve) => {
    requestProfilerMiddleware(req as never, res as never, () => {
      for (const sql of queries) profilingLogger.logQuery(sql, [], undefined);
      res.emit('finish');
      resolve();
    });
  });
}

describe('request profiler', () => {
  beforeEach(() => resetProfile());

  it('reports latency, queries per request and statuses for each route', async () => {
    await request('/a', 200, ['SELECT 1', 'SELECT $1']);
    await request('/a', 200, ['SELECT 1']);
    await request('/b', 403, []);

    const report = renderProfileReport();

    expect(report).toMatch(/GET \/a \| 2 \|.*\| 1\.5, 2 \| \{"200":2\}/);
    expect(report).toMatch(/GET \/b \| 1 \|.*\| 0\.0, 0 \| \{"403":1\}/);
    expect(report).toContain('2 | SELECT 1');
  });

  it('keeps memory bounded for a busy route', async () => {
    for (let i = 0; i < 6000; i++) await request('/hot', 200, []);

    const line = renderProfileReport()
      .split('\n')
      .find((row) => row.startsWith('GET /hot'));

    expect(Number(line?.split(' | ')[1])).toBeLessThan(6000);
  });
});
