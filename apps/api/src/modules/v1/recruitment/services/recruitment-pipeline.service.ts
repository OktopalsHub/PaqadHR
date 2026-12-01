import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CandidateStatus } from 'src/common/enums';
import type { QueryDeepPartialEntity } from 'typeorm';
import { IsNull, Repository } from 'typeorm';

import { CandidateStageHistory } from '../entities/candidate-stage-history.entity';
import { Candidate } from '../entities/candidate.entity';
import { JobOpening } from '../entities/job-opening.entity';
import { PipelineStage } from '../entities/pipeline-stage.entity';
import { assertCandidateTransition } from '../utils/candidate-status-transitions';
import { CandidateService } from './candidate.service';
import { RecruitmentCandidateMailer } from './recruitment-candidate-mailer.service';
import { RecruitmentEmailTemplateService } from './recruitment-email-template.service';

const DEFAULT_STAGES: Array<{ name: string; type: CandidateStatus }> = [
  { name: 'Applied', type: CandidateStatus.APPLIED },
  { name: 'Screening', type: CandidateStatus.SCREENING },
  { name: 'Interview', type: CandidateStatus.INTERVIEW },
  { name: 'Offer', type: CandidateStatus.OFFER },
  { name: 'Hired', type: CandidateStatus.HIRED },
  { name: 'Rejected', type: CandidateStatus.REJECTED },
];

export type StageInput = {
  name: string;
  type: CandidateStatus;
  autoEmailTemplateId?: string | null;
  color?: string | null;
};

@Injectable()
export class RecruitmentPipelineService {
  constructor(
    @InjectRepository(PipelineStage) private readonly stages: Repository<PipelineStage>,
    @InjectRepository(Candidate) private readonly candidates: Repository<Candidate>,
    @InjectRepository(CandidateStageHistory)
    private readonly history: Repository<CandidateStageHistory>,
    private readonly candidateService: CandidateService,
    private readonly mailer: RecruitmentCandidateMailer,
    private readonly templates: RecruitmentEmailTemplateService,
  ) {}

  async getStages(tenantId: string, jobOpeningId: string | null = null): Promise<PipelineStage[]> {
    if (jobOpeningId) {
      const own = await this.stages.find({
        where: { tenantId, jobOpeningId },
        order: { position: 'ASC' },
      });
      if (own.length > 0) return own;
    }
    const defaults = await this.stages.find({
      where: { tenantId, jobOpeningId: IsNull() },
      order: { position: 'ASC' },
    });
    if (defaults.length > 0) return defaults;
    // Two first requests can both see no stages; the advisory lock makes only one create them.
    return this.stages.manager.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `recruitment-default-stages:${tenantId}`,
      ]);
      const existing = await manager.find(PipelineStage, {
        where: { tenantId, jobOpeningId: IsNull() },
        order: { position: 'ASC' },
      });
      if (existing.length > 0) return existing;
      return manager.save(
        PipelineStage,
        DEFAULT_STAGES.map((stage, position) =>
          manager.create(PipelineStage, { ...stage, tenantId, jobOpeningId: null, position }),
        ),
      );
    });
  }

  async addStage(tenantId: string, input: StageInput, jobOpeningId: string | null = null) {
    await this.assertTemplate(tenantId, input.autoEmailTemplateId);
    await this.assertJobInTenant(tenantId, jobOpeningId);
    const existing = await this.getStages(tenantId, jobOpeningId);
    const scoped = existing.filter((stage) => stage.jobOpeningId === jobOpeningId);
    const base =
      scoped.length > 0 ? scoped : await this.cloneIntoJob(tenantId, jobOpeningId, existing);
    return this.stages.save(
      this.stages.create({ ...input, tenantId, jobOpeningId, position: base.length }),
    );
  }

  async updateStage(tenantId: string, stageId: string, input: Partial<StageInput>) {
    const stage = await this.findStage(tenantId, stageId);
    await this.assertTemplate(tenantId, input.autoEmailTemplateId);
    await this.stages.update({ id: stage.id, tenantId }, input);
    return this.findStage(tenantId, stageId);
  }

  async reorder(tenantId: string, orderedIds: string[], jobOpeningId: string | null = null) {
    await this.assertJobInTenant(tenantId, jobOpeningId);
    let current = await this.getStages(tenantId, jobOpeningId);
    let ids = orderedIds;
    if (new Set(orderedIds).size !== orderedIds.length) {
      throw new BadRequestException('Reorder must list every stage in the pipeline exactly once');
    }
    // A job without its own stages shows the workspace defaults. Reordering those in place
    // would reorder every job that uses them, so the job gets its own copy first.
    if (jobOpeningId && current.some((stage) => stage.jobOpeningId !== jobOpeningId)) {
      const known = new Set(current.map((stage) => stage.id));
      if (orderedIds.length !== known.size || orderedIds.some((id) => !known.has(id))) {
        throw new BadRequestException('Reorder must list every stage in the pipeline exactly once');
      }
      const copies = await this.cloneIntoJob(tenantId, jobOpeningId, current);
      const copyOf = new Map(current.map((stage, index) => [stage.id, copies[index].id]));
      ids = orderedIds.map((id) => copyOf.get(id) as string);
      current = copies;
    }
    const known = new Set(current.map((stage) => stage.id));
    if (ids.length !== known.size || ids.some((id) => !known.has(id))) {
      throw new BadRequestException('Reorder must list every stage in the pipeline exactly once');
    }
    await this.stages.query(
      `UPDATE recruitment_pipeline_stage AS stage
         SET position = ordered.position - 1
         FROM unnest($1::uuid[]) WITH ORDINALITY AS ordered(id, position)
        WHERE stage.id = ordered.id AND stage.tenant_id = $2`,
      [ids, tenantId],
    );
    return this.getStages(tenantId, jobOpeningId);
  }

  async removeStage(tenantId: string, stageId: string) {
    await this.stages.manager.transaction(async (manager) => {
      // A move into this stage takes a shared lock on it, so the count below cannot go stale.
      const stage = await manager.findOne(PipelineStage, {
        where: { id: stageId, tenantId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!stage) throw new NotFoundException('Pipeline stage not found');
      const inUse = await manager.count(Candidate, { where: { tenantId, stageId } });
      if (inUse > 0) {
        throw new BadRequestException('Move candidates out of this stage before deleting it');
      }
      await manager.delete(PipelineStage, { id: stage.id, tenantId });
    });
  }

  async moveCandidate(input: {
    tenantId: string;
    candidateId: string;
    stageId: string;
    actorMemberId: string;
    actorName?: string;
    reason?: string;
    /** false sends nothing; omitted sends the stage's automatic email. */
    sendEmail?: boolean;
    /** Sent instead of the stage's automatic email. */
    emailTemplateId?: string;
  }) {
    const candidate = await this.candidateService.getCandidate(input.candidateId, input.tenantId);
    const stage = await this.findStage(input.tenantId, input.stageId);
    if (stage.jobOpeningId && stage.jobOpeningId !== candidate.jobOpeningId) {
      throw new BadRequestException('Stage belongs to a different job');
    }
    if (candidate.stageId === stage.id) return candidate;
    // Checked before anything changes, so a template from another workspace cannot half-apply a move.
    await this.assertTemplate(input.tenantId, input.emailTemplateId);

    const statusChanged = candidate.status !== stage.type;
    if (statusChanged) assertCandidateTransition(candidate.status, stage.type);

    await this.candidates.manager.transaction(async (manager) => {
      const lockedStage = await manager.findOne(PipelineStage, {
        where: { id: stage.id, tenantId: input.tenantId },
        lock: { mode: 'pessimistic_read' },
      });
      if (!lockedStage) throw new NotFoundException('Pipeline stage not found');
      const set: QueryDeepPartialEntity<Candidate> = {
        stageId: stage.id,
        currentStage: { name: stage.name, startedAt: new Date() },
      };
      if (statusChanged) {
        set.status = stage.type;
        if (stage.type === CandidateStatus.WITHDRAWN) set.withdrawnAt = new Date();
      }
      const moved = await manager
        .getRepository(Candidate)
        .createQueryBuilder()
        .update()
        .set(set)
        .where({ id: candidate.id, tenantId: input.tenantId, status: candidate.status })
        .andWhere('stage_id IS NOT DISTINCT FROM :fromStageId', {
          fromStageId: candidate.stageId ?? null,
        })
        .execute();
      if (!moved.affected) {
        throw new ConflictException('Candidate was moved by someone else; reload and try again');
      }
      await manager.save(
        CandidateStageHistory,
        manager.create(CandidateStageHistory, {
          tenantId: input.tenantId,
          candidateId: candidate.id,
          fromStageId: candidate.stageId,
          toStageId: stage.id,
          actorMemberId: input.actorMemberId,
          reason: input.reason?.slice(0, 500) ?? null,
        }),
      );
    });
    if (statusChanged) {
      this.candidateService.recordStatusActivity(candidate, stage.type, input.actorMemberId);
    }

    const templateId =
      input.sendEmail === false ? null : (input.emailTemplateId ?? stage.autoEmailTemplateId);
    if (templateId) {
      await this.mailer
        .send({
          tenantId: input.tenantId,
          candidateId: candidate.id,
          templateId,
          actorMemberId: input.actorMemberId,
          actorName: input.actorName,
          stageName: stage.name,
          trigger: 'stage',
        })
        .catch(() => undefined);
    }
    return this.candidateService.getCandidate(candidate.id, input.tenantId);
  }

  /** Status change from the API: lands the candidate in the matching pipeline stage, without emailing. */
  async changeStatus(input: {
    tenantId: string;
    candidateId: string;
    status: CandidateStatus;
    actorMemberId: string;
  }) {
    const candidate = await this.candidateService.getCandidate(input.candidateId, input.tenantId);
    const stages = await this.getStages(input.tenantId, candidate.jobOpeningId);
    const stage = stages.find((s) => s.type === input.status);
    if (!stage) {
      return this.candidateService.updateCandidateStatus(
        input.candidateId,
        input.tenantId,
        { status: input.status },
        input.actorMemberId,
      );
    }
    return this.moveCandidate({
      tenantId: input.tenantId,
      candidateId: input.candidateId,
      stageId: stage.id,
      actorMemberId: input.actorMemberId,
      sendEmail: false,
    });
  }

  /** Places a new applicant in the first pipeline stage and sends that stage's automatic email. */
  async onApplicationReceived(candidate: Pick<Candidate, 'id' | 'tenantId' | 'jobOpeningId'>) {
    const [first] = await this.getStages(candidate.tenantId, candidate.jobOpeningId);
    if (!first) return;
    await this.candidates.update(
      { id: candidate.id, tenantId: candidate.tenantId },
      { stageId: first.id },
    );
    if (!first.autoEmailTemplateId) return;
    await this.mailer.send({
      tenantId: candidate.tenantId,
      candidateId: candidate.id,
      templateId: first.autoEmailTemplateId,
      stageName: first.name,
      trigger: 'stage',
    });
  }

  stageHistory(tenantId: string, candidateId: string) {
    return this.history.find({
      where: { tenantId, candidateId },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }

  private async assertTemplate(tenantId: string, templateId?: string | null) {
    if (templateId) await this.templates.get(tenantId, templateId);
  }

  private async assertJobInTenant(tenantId: string, jobOpeningId: string | null) {
    if (!jobOpeningId) return;
    const owned = await this.stages.manager.exists(JobOpening, {
      where: { id: jobOpeningId, tenantId },
    });
    if (!owned) throw new NotFoundException('Job opening not found');
  }

  private async findStage(tenantId: string, stageId: string) {
    const stage = await this.stages.findOne({ where: { id: stageId, tenantId } });
    if (!stage) throw new NotFoundException('Pipeline stage not found');
    return stage;
  }

  private async cloneIntoJob(
    tenantId: string,
    jobOpeningId: string | null,
    source: PipelineStage[],
  ) {
    return this.stages.save(
      source.map((stage, position) =>
        this.stages.create({
          tenantId,
          jobOpeningId,
          name: stage.name,
          type: stage.type,
          position,
          autoEmailTemplateId: stage.autoEmailTemplateId,
          color: stage.color,
        }),
      ),
    );
  }
}
