import { LeaveDashboardService } from './leave-dashboard.service';

function repository(countRow: unknown, recentRows: unknown[]) {
  const make = (terminal: 'getRawOne' | 'getMany', value: unknown) => {
    const qb: Record<string, jest.Mock> = {};
    for (const method of [
      'select',
      'addSelect',
      'where',
      'andWhere',
      'setParameters',
      'leftJoin',
      'orderBy',
      'addOrderBy',
      'limit',
    ]) {
      qb[method] = jest.fn().mockReturnValue(qb);
    }
    qb[terminal] = jest.fn().mockResolvedValue(value);
    return qb;
  };
  const counts = make('getRawOne', countRow);
  const recent = make('getMany', recentRows);
  return {
    counts,
    recent,
    repo: { createQueryBuilder: jest.fn().mockReturnValueOnce(counts).mockReturnValueOnce(recent) },
  };
}

describe('LeaveDashboardService.getSummary', () => {
  it('returns counts and the five most recent requests for the whole workspace', async () => {
    const { repo, recent, counts } = repository({ pending: '2', onLeaveToday: '1' }, [
      {
        id: 'l1',
        startDate: '2026-12-01',
        endDate: '2026-12-03',
        status: 'approved',
        requester: { id: 'm1', firstName: 'Ada', lastName: null },
        leaveTypes: { name: 'Annual' },
      },
    ]);
    const service = new LeaveDashboardService(repo as never);

    const summary = await service.getSummary('t1', undefined, '2026-12-01');

    expect(summary.pending).toBe(2);
    expect(summary.onLeaveToday).toBe(1);
    expect(summary.recent[0]).toMatchObject({
      requester: { id: 'm1', firstName: 'Ada', lastName: '' },
      leaveType: { name: 'Annual' },
    });
    expect(recent.limit).toHaveBeenCalledWith(5);
    expect(counts.andWhere).not.toHaveBeenCalled();
  });

  it('scopes both queries to the given members, and answers without querying for an empty team', async () => {
    const scoped = repository({ pending: '0', onLeaveToday: '0' }, []);
    await new LeaveDashboardService(scoped.repo as never).getSummary(
      't1',
      ['m1', 'm2'],
      '2026-12-01',
    );
    for (const qb of [scoped.counts, scoped.recent]) {
      expect(qb.andWhere).toHaveBeenCalledWith('leave.requestedBy IN (:...requesterIds)', {
        requesterIds: ['m1', 'm2'],
      });
    }

    const empty = repository({}, []);
    const result = await new LeaveDashboardService(empty.repo as never).getSummary('t1', []);
    expect(result).toEqual({ pending: 0, onLeaveToday: 0, recent: [] });
    expect(empty.counts.getRawOne).not.toHaveBeenCalled();
  });
});
