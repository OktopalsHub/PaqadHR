import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { CandidateStatus } from 'src/common/enums';
import { In, Repository } from 'typeorm';

import { CreateOfferDto } from '../dto/recruitment-extras.dto';
import { RecruitmentOffer } from '../entities/recruitment-offer.entity';
import { CandidateService } from './candidate.service';
import { RecruitmentCandidateMailer } from './recruitment-candidate-mailer.service';
import { RecruitmentPipelineService } from './recruitment-pipeline.service';

const MAX_LISTED_OFFERS = 100;

const OFFER_COLUMNS = {
  id: true,
  amount: true,
  currency: true,
  startDate: true,
  status: true,
  notes: true,
  sentAt: true,
  respondedAt: true,
  createdAt: true,
} as const;

@Injectable()
export class RecruitmentOfferService {
  constructor(
    @InjectRepository(RecruitmentOffer) private readonly offers: Repository<RecruitmentOffer>,
    private readonly candidateService: CandidateService,
    private readonly mailer: RecruitmentCandidateMailer,
    private readonly pipeline: RecruitmentPipelineService,
  ) {}

  list(tenantId: string, candidateId: string) {
    return this.offers.find({
      where: { tenantId, candidateId },
      select: OFFER_COLUMNS,
      order: { createdAt: 'DESC' },
      take: MAX_LISTED_OFFERS,
    });
  }

  async create(tenantId: string, candidateId: string, memberId: string, dto: CreateOfferDto) {
    await this.candidateService.getCandidate(candidateId, tenantId);
    const offer = await this.offers.manager.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `recruitment-offer:${tenantId}:${candidateId}`,
      ]);
      const repo = manager.getRepository(RecruitmentOffer);
      const open = await repo.exists({
        where: { tenantId, candidateId, status: In(['DRAFT', 'SENT']) },
      });
      if (open) throw new ConflictException('This candidate already has an open offer');
      return repo.save(
        repo.create({
          tenantId,
          candidateId,
          amount: dto.amount.toFixed(2),
          currency: dto.currency.toUpperCase(),
          startDate: dto.startDate ?? null,
          notes: dto.notes ?? null,
          status: 'DRAFT',
          createdByMemberId: memberId,
        }),
      );
    });
    return this.get(tenantId, offer.id);
  }

  async send(tenantId: string, offerId: string, memberId: string, templateId?: string) {
    const offer = await this.get(tenantId, offerId);
    if (offer.status !== 'DRAFT') throw new BadRequestException('Only draft offers can be sent');
    const candidate = await this.candidateService.getCandidate(offer.candidateId, tenantId);
    if (candidate.status !== CandidateStatus.OFFER) {
      throw new BadRequestException(
        'Move the candidate to the Offer stage before sending an offer',
      );
    }
    const claimed = await this.offers.update(
      { id: offerId, tenantId, status: 'DRAFT' },
      { status: 'SENT', sentAt: new Date() },
    );
    if (!claimed.affected) throw new ConflictException('This offer was already sent');
    if (templateId) {
      try {
        const log = await this.mailer.send({
          tenantId,
          candidateId: candidate.id,
          templateId,
          actorMemberId: memberId,
          trigger: 'manual',
        });
        if (log.status !== 'sent')
          throw new BadRequestException('The offer email could not be sent');
      } catch (error) {
        await this.offers.update(
          { id: offerId, tenantId, status: 'SENT' },
          { status: 'DRAFT', sentAt: null },
        );
        throw error;
      }
    }
    return this.get(tenantId, offerId);
  }

  async respond(
    tenantId: string,
    offerId: string,
    memberId: string,
    outcome: 'ACCEPTED' | 'DECLINED',
  ) {
    const offer = await this.get(tenantId, offerId);
    if (offer.status !== 'SENT') throw new BadRequestException('Only sent offers can be answered');
    const claimed = await this.offers.update(
      { id: offerId, tenantId, status: 'SENT' },
      { status: outcome, respondedAt: new Date() },
    );
    if (!claimed.affected) throw new ConflictException('This offer was already answered');
    try {
      // Moves the pipeline stage together with the status, so the board matches the offer.
      await this.pipeline.changeStatus({
        tenantId,
        candidateId: offer.candidateId,
        status: outcome === 'ACCEPTED' ? CandidateStatus.HIRED : CandidateStatus.WITHDRAWN,
        actorMemberId: memberId,
      });
    } catch (error) {
      await this.offers.update(
        { id: offerId, tenantId, status: outcome },
        { status: 'SENT', respondedAt: null },
      );
      throw error;
    }
    return this.get(tenantId, offerId);
  }

  private async get(tenantId: string, id: string) {
    const offer = await this.offers.findOne({
      where: { id, tenantId },
      select: { ...OFFER_COLUMNS, candidateId: true },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    return offer;
  }
}
