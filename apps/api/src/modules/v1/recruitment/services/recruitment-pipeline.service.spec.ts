import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CandidateStatus } from 'src/common/enums';

import { RecruitmentPipelineService } from './recruitment-pipeline.service';

describe('RecruitmentPipelineService.moveCandidate', () => {
  const stage = {
    id: 'stage-2',
    name: 'Interview',
    type: CandidateStatus.INTERVIEW,
    jobOpeningId: null,
    autoEmailTemplateId: 'template-stage',
  };
  const candidate = {
    id: 'cand-1',
    jobOpeningId: 'job-1',
    stageId: 'stage-1',
    status: CandidateStatus.INTERVIEW,
  };

  let affected: number;
  let historySaved: jest.Mock;
  let mailerSend: jest.Mock;
  let assertTemplate: jest.Mock;
  let service: RecruitmentPipelineService;

  beforeEach(() => {
    affected = 1;
    historySaved = jest.fn();
    mailerSend = jest.fn().mockResolvedValue(undefined);
    const qb: Record<string, jest.Mock> = {};
    for (const m of ['update', 'set', 'where', 'andWhere']) qb[m] = jest.fn().mockReturnValue(qb);
    qb.execute = jest.fn(async () => ({ affected }));
    const manager = {
      findOne: jest.fn().mockResolvedValue(stage),
      getRepository: () => ({ createQueryBuilder: () => qb }),
      create: jest.fn((_e, v) => v),
      save: historySaved,
    };
    assertTemplate = jest.fn().mockResolvedValue(undefined);
    service = new RecruitmentPipelineService(
      { findOne: jest.fn().mockResolvedValue(stage) } as never,
      {
        update: jest.fn().mockResolvedValue(undefined),
        manager: { transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)) },
      } as never,
      { create: jest.fn((v) => v), save: jest.fn().mockResolvedValue(undefined) } as never,
      {
        getCandidate: jest.fn().mockResolvedValue(candidate),
        recordStatusActivity: jest.fn(),
      } as never,
      { send: mailerSend } as never,
      { get: assertTemplate } as never,
    );
  });

  const move = (extra: { sendEmail?: boolean; emailTemplateId?: string } = {}) =>
    service.moveCandidate({
      tenantId: 'tenant-1',
      candidateId: candidate.id,
      stageId: stage.id,
      actorMemberId: 'member-1',
      ...extra,
    });

  it("sends the stage's automatic email when nothing is specified", async () => {
    await move();
    expect(mailerSend).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: 'template-stage', trigger: 'stage' }),
    );
  });

  it('sends the chosen template instead of the stage default', async () => {
    await move({ emailTemplateId: 'template-chosen' });
    expect(assertTemplate).toHaveBeenCalledWith('tenant-1', 'template-chosen');
    expect(mailerSend).toHaveBeenCalledTimes(1);
    expect(mailerSend).toHaveBeenCalledWith(
      expect.objectContaining({ templateId: 'template-chosen' }),
    );
  });

  it('sends nothing when the recruiter opts out', async () => {
    await move({ sendEmail: false });
    expect(mailerSend).not.toHaveBeenCalled();
  });

  it('does not move the candidate when the chosen template is not theirs', async () => {
    assertTemplate.mockRejectedValue(new Error('not found'));
    await expect(move({ emailTemplateId: 'foreign' })).rejects.toThrow('not found');
    expect(mailerSend).not.toHaveBeenCalled();
  });

  it('records history with the move and refuses when someone else moved the candidate first', async () => {
    await move();
    expect(historySaved).toHaveBeenCalledTimes(1);
    affected = 0;
    historySaved.mockClear();
    await expect(move()).rejects.toThrow('moved by someone else');
    expect(historySaved).not.toHaveBeenCalled();
    expect(mailerSend).toHaveBeenCalledTimes(1);
  });
});

describe('RecruitmentPipelineService stage management', () => {
  const defaults = [
    { id: 'd1', jobOpeningId: null, name: 'Applied', type: CandidateStatus.APPLIED, color: 'blue' },
    { id: 'd2', jobOpeningId: null, name: 'Hired', type: CandidateStatus.HIRED, color: null },
  ];

  function build(options: { jobOwned?: boolean; inUse?: number } = {}) {
    const manager = {
      exists: jest.fn().mockResolvedValue(options.jobOwned ?? true),
      findOne: jest.fn().mockResolvedValue({ id: 's1' }),
      count: jest.fn().mockResolvedValue(options.inUse ?? 0),
      delete: jest.fn().mockResolvedValue(undefined),
      transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)),
    };
    const stages = {
      manager,
      find: jest.fn(async ({ where }: { where: { jobOpeningId: unknown } }) =>
        typeof where.jobOpeningId === 'string' ? [] : defaults,
      ),
      create: jest.fn((v) => v),
      save: jest.fn(async (rows: Array<Record<string, unknown>>) =>
        rows.map((row, index) => ({ ...row, id: `c${index + 1}` })),
      ),
      query: jest.fn().mockResolvedValue(undefined),
    };
    const service = new RecruitmentPipelineService(
      stages as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { get: jest.fn() } as never,
    );
    return { service, stages, manager };
  }

  it('rejects a reorder that repeats an id', async () => {
    const { service, stages } = build();
    await expect(service.reorder('t1', ['d1', 'd1'])).rejects.toBeInstanceOf(BadRequestException);
    expect(stages.query).not.toHaveBeenCalled();
  });

  it('gives a job its own copy of the defaults before reordering, keeping colors', async () => {
    const { service, stages } = build();
    await service.reorder('t1', ['d2', 'd1'], 'job-1');
    expect(stages.save).toHaveBeenCalledWith([
      expect.objectContaining({ jobOpeningId: 'job-1', name: 'Applied', color: 'blue' }),
      expect.objectContaining({ jobOpeningId: 'job-1', name: 'Hired' }),
    ]);
    expect(stages.query).toHaveBeenCalledWith(expect.any(String), [['c2', 'c1'], 't1']);
  });

  it('refuses stages for a job in another workspace', async () => {
    const { service, stages } = build({ jobOwned: false });
    await expect(
      service.addStage('t1', { name: 'X', type: CandidateStatus.SCREENING }, 'foreign-job'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(stages.save).not.toHaveBeenCalled();
  });

  it('deletes an empty stage and refuses one that still holds candidates', async () => {
    const empty = build();
    await empty.service.removeStage('t1', 's1');
    expect(empty.manager.delete).toHaveBeenCalled();

    const busy = build({ inUse: 2 });
    await expect(busy.service.removeStage('t1', 's1')).rejects.toBeInstanceOf(BadRequestException);
    expect(busy.manager.delete).not.toHaveBeenCalled();
  });
});
