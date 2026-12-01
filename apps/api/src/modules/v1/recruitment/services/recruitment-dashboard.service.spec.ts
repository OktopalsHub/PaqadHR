import { CandidateStatus } from 'src/common/enums';

import { RecruitmentDashboardService } from './recruitment-dashboard.service';

function chain(result: { getMany?: unknown[]; getRawMany?: unknown[] }) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'select',
    'addSelect',
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'limit',
    'leftJoin',
    'groupBy',
    'addGroupBy',
  ]) {
    qb[method] = jest.fn().mockReturnValue(qb);
  }
  qb.getMany = jest.fn().mockResolvedValue(result.getMany ?? []);
  qb.getRawMany = jest.fn().mockResolvedValue(result.getRawMany ?? []);
  return qb;
}

describe('RecruitmentDashboardService.getSummary', () => {
  it('sums grouped status counts into totals, active counts and per-role applicants', async () => {
    const jobs = {
      count: jest.fn().mockResolvedValue(2),
      createQueryBuilder: jest.fn(() =>
        chain({
          getMany: [
            { id: 'job-a', title: 'Engineer', employmentType: 'FULL_TIME', status: 'ACTIVE' },
            { id: 'job-b', title: 'Designer', employmentType: 'CONTRACT', status: 'ACTIVE' },
          ],
        }),
      ),
    };
    const countRows = [
      { jobOpeningId: 'job-a', status: CandidateStatus.APPLIED, count: '3' },
      { jobOpeningId: 'job-a', status: CandidateStatus.HIRED, count: '1' },
      { jobOpeningId: 'job-b', status: CandidateStatus.REJECTED, count: '2' },
      { jobOpeningId: 'job-b', status: CandidateStatus.INTERVIEW, count: '4' },
    ];
    const candidates = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(chain({ getRawMany: countRows }))
        .mockReturnValueOnce(chain({ getMany: [] })),
    };
    const service = new RecruitmentDashboardService(jobs as never, candidates as never);

    const summary = await service.getSummary('tenant-1');

    expect(summary.totalCandidates).toBe(10);
    expect(summary.activeCandidates).toBe(7);
    expect(summary.statusCounts).toEqual({
      [CandidateStatus.APPLIED]: 3,
      [CandidateStatus.HIRED]: 1,
      [CandidateStatus.REJECTED]: 2,
      [CandidateStatus.INTERVIEW]: 4,
    });
    expect(summary.vacancies.map((job) => [job.id, job.applicantCount])).toEqual([
      ['job-a', 4],
      ['job-b', 6],
    ]);
  });

  it('limits the recent applicants it asks for', async () => {
    const recent = chain({ getMany: [] });
    const jobs = { count: jest.fn().mockResolvedValue(0), createQueryBuilder: () => chain({}) };
    const candidates = {
      createQueryBuilder: jest
        .fn()
        .mockReturnValueOnce(chain({ getRawMany: [] }))
        .mockReturnValueOnce(recent),
    };

    await new RecruitmentDashboardService(jobs as never, candidates as never).getSummary('t');

    expect(recent.limit).toHaveBeenCalledWith(50);
    expect(recent.where).toHaveBeenCalledWith('candidate.tenantId = :tenantId', { tenantId: 't' });
  });
});
