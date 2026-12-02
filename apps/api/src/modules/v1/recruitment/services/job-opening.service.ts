import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JobStatus } from 'src/common/enums';
import { Repository } from 'typeorm';

import type { JobFilterOptions } from '../../../../common/interfaces/job-filter-options.interface';
import { ProductAnalyticsService } from '../../../../common/observability/product-analytics.service';
import { ActivitiesService } from '../../activities/services/activities.service';
import { Department } from '../../departments/entities/department.entity';
import type { CreateJobOpeningDto } from '../dto/index';
import type { UpdateJobOpeningDto } from '../dto/update-job-opening.dto';
import type { JobOpening } from '../entities/job-opening.entity';
import { JobOpeningRepository } from '../repositories/job-opening.repository';

@Injectable()
export class JobOpeningService {
  constructor(
    private readonly jobOpeningRepository: JobOpeningRepository,
    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,
    private readonly activitiesService: ActivitiesService,
    private readonly productAnalytics: ProductAnalyticsService,
  ) {}
  async createJob(
    tenantId: string,
    memberId: string,
    createJobOpeningDto: CreateJobOpeningDto,
  ): Promise<JobOpening> {
    await this.assertDepartmentInTenant(tenantId, createJobOpeningDto.departmentId);
    const jobData = {
      title: createJobOpeningDto.title,
      departmentId: createJobOpeningDto.departmentId ?? null,
      position: createJobOpeningDto.position,
      employmentType: createJobOpeningDto.employmentType,
      experienceLevel: createJobOpeningDto.experienceLevel,
      location: createJobOpeningDto.location,
      description: createJobOpeningDto.description,
      requirements: createJobOpeningDto.requirements,
      responsibilities: createJobOpeningDto.responsibilities,
      preferredQualifications: createJobOpeningDto.preferredQualifications,
      requiredSkills: createJobOpeningDto.requiredSkills,
      minimumSalary: createJobOpeningDto.minimumSalary,
      maximumSalary: createJobOpeningDto.maximumSalary,
      currency: createJobOpeningDto.currency,
      benefits: createJobOpeningDto.benefits,
      numberOfOpenings: createJobOpeningDto.numberOfOpenings,
      applicationDeadline: createJobOpeningDto.applicationDeadline,
      isUrgent: createJobOpeningDto.isUrgent || false,
      customQuestions: createJobOpeningDto.customQuestions,
      tenantId,
      tenantMemberId: memberId,
      hiringManagerId: memberId,
      status: JobStatus.DRAFT,
    };
    const job = await this.jobOpeningRepository.save(this.jobOpeningRepository.create(jobData));

    void this.activitiesService
      .queueActivity({
        tenantId,
        actorMemberId: memberId,
        action: 'recruitment.job_created',
        resourceType: 'job_opening',
        resourceId: job.id,
        description: `Job opening "${createJobOpeningDto.title}" created`,
        metadata: {
          title: createJobOpeningDto.title,
          employmentType: createJobOpeningDto.employmentType,
        },
      })
      .catch(() => {});

    return job;
  }
  private async assertDepartmentInTenant(tenantId: string, departmentId?: string | null) {
    if (!departmentId) return;
    const exists = await this.departmentRepository.exists({
      where: { id: departmentId, tenantId },
    });
    if (!exists) throw new BadRequestException('Department not found');
  }
  async getJobsByTenant(
    tenantId: string,
    memberId: string,
    filters?: JobFilterOptions,
  ): Promise<{ jobs: JobOpening[]; total: number }> {
    const result = await this.jobOpeningRepository.findAllByTenantMember(
      tenantId,
      memberId,
      filters,
    );
    return result;
  }
  async getJob(jobId: string, tenantId: string, memberId: string): Promise<JobOpening> {
    const job = await this.jobOpeningRepository.findByTenantMemberAndId(tenantId, memberId, jobId);
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    return job;
  }
  async updateJob(
    jobId: string,
    tenantId: string,
    memberId: string,
    updateJobOpeningDto: UpdateJobOpeningDto,
  ): Promise<JobOpening> {
    await this.getJob(jobId, tenantId, memberId);
    await this.assertDepartmentInTenant(tenantId, updateJobOpeningDto.departmentId);
    await this.jobOpeningRepository.update({ id: jobId, tenantId }, updateJobOpeningDto);
    const updatedJob = await this.jobOpeningRepository.findOne({
      where: { id: jobId, tenantId },
    });
    if (!updatedJob) {
      throw new NotFoundException('Job not found');
    }
    return updatedJob;
  }
  async deleteJob(jobId: string, tenantId: string, memberId: string): Promise<void> {
    const job = await this.getJob(jobId, tenantId, memberId);
    if (job.interviews && job.interviews.length > 0) {
      throw new ForbiddenException('Cannot delete job with existing applications');
    }
    await this.jobOpeningRepository.softDelete(jobId);

    void this.activitiesService
      .queueActivity({
        tenantId,
        actorMemberId: memberId,
        action: 'recruitment.job_deleted',
        resourceType: 'job_opening',
        resourceId: jobId,
        description: `Job opening "${job.title}" deleted`,
        metadata: { title: job.title },
      })
      .catch(() => {});
  }
  async activateJob(jobId: string, tenantId: string, memberId: string): Promise<JobOpening> {
    const job = await this.getJob(jobId, tenantId, memberId);
    if (job.status === JobStatus.ACTIVE) {
      throw new ConflictException('Job is already active');
    }
    if (job.status !== JobStatus.DRAFT && job.status !== JobStatus.INACTIVE) {
      throw new ForbiddenException('Only draft or inactive jobs can be activated');
    }
    await this.jobOpeningRepository.update(jobId, {
      status: JobStatus.ACTIVE,
      publishedAt: new Date(),
    });
    const updatedJob = await this.jobOpeningRepository.findOne({
      where: { id: jobId },
    });
    if (!updatedJob) {
      throw new NotFoundException('Job not found');
    }

    void this.activitiesService
      .queueActivity({
        tenantId,
        actorMemberId: memberId,
        action: 'recruitment.job_activated',
        resourceType: 'job_opening',
        resourceId: jobId,
        description: `Job opening "${job.title}" activated`,
        metadata: { title: job.title },
      })
      .catch(() => {});

    this.productAnalytics.capture(memberId, 'job_published', { tenantId });

    return updatedJob;
  }
  async deactivateJob(jobId: string, tenantId: string, memberId: string): Promise<JobOpening> {
    const job = await this.getJob(jobId, tenantId, memberId);
    if (job.status !== JobStatus.ACTIVE) {
      throw new ConflictException('Only active jobs can be deactivated');
    }
    await this.jobOpeningRepository.update(jobId, {
      status: JobStatus.INACTIVE,
    });
    const updatedJob = await this.jobOpeningRepository.findOne({
      where: { id: jobId },
    });
    if (!updatedJob) {
      throw new NotFoundException('Job not found');
    }

    void this.activitiesService
      .queueActivity({
        tenantId,
        actorMemberId: memberId,
        action: 'recruitment.job_deactivated',
        resourceType: 'job_opening',
        resourceId: jobId,
        description: `Job opening "${job.title}" deactivated`,
        metadata: { title: job.title },
      })
      .catch(() => {});

    return updatedJob;
  }
  async closeJob(jobId: string, tenantId: string, memberId: string): Promise<JobOpening> {
    const job = await this.getJob(jobId, tenantId, memberId);
    if (job.status === JobStatus.CLOSED) {
      throw new ConflictException('Job is already closed');
    }
    if (job.status === JobStatus.ARCHIVED) {
      throw new ConflictException('Archived jobs cannot be closed');
    }
    await this.jobOpeningRepository.update(jobId, {
      status: JobStatus.CLOSED,
      closedAt: new Date(),
    });
    const updatedJob = await this.jobOpeningRepository.findOne({
      where: { id: jobId },
    });
    if (!updatedJob) {
      throw new NotFoundException('Job not found');
    }

    void this.activitiesService
      .queueActivity({
        tenantId,
        actorMemberId: memberId,
        action: 'recruitment.job_closed',
        resourceType: 'job_opening',
        resourceId: jobId,
        description: `Job opening "${job.title}" closed`,
        metadata: { title: job.title },
      })
      .catch(() => {});

    return updatedJob;
  }
  async archiveJob(jobId: string, tenantId: string, memberId: string): Promise<JobOpening> {
    const job = await this.getJob(jobId, tenantId, memberId);
    if (job.status !== JobStatus.CLOSED) {
      throw new ConflictException('Only closed jobs can be archived');
    }
    await this.jobOpeningRepository.update(jobId, {
      status: JobStatus.ARCHIVED,
    });
    const updatedJob = await this.jobOpeningRepository.findOne({
      where: { id: jobId },
    });
    if (!updatedJob) {
      throw new NotFoundException('Job not found');
    }
    return updatedJob;
  }
  async getActiveJobs(filters?: JobFilterOptions): Promise<{ jobs: JobOpening[]; total: number }> {
    const activeFilters = {
      ...filters,
      status: JobStatus.ACTIVE,
    };
    return this.jobOpeningRepository.findPublicJobs(activeFilters);
  }
  async getActiveJob(jobId: string): Promise<JobOpening> {
    const job = await this.jobOpeningRepository.findActiveJobById(jobId);
    if (!job) {
      throw new NotFoundException('Job not found or not available');
    }
    return job;
  }
  async getDepartmentsByTenant(tenantId: string): Promise<{ id: string; name: string }[]> {
    const departments = await this.departmentRepository.find({
      where: { tenantId },
      select: { id: true, name: true },
      order: { name: 'ASC' },
    });
    return departments.map((dept) => ({ id: dept.id, name: dept.name }));
  }
  async getActiveDepartments(tenantId: string): Promise<{ id: string; name: string }[]> {
    return this.jobOpeningRepository.getActiveDepartments(tenantId);
  }
  async getActiveLocations(tenantId: string): Promise<string[]> {
    return this.jobOpeningRepository.getActiveLocations(tenantId);
  }
  async getPublicJobStats(tenantId: string): Promise<{
    totalActiveJobs: number;
    totalDepartments: number;
    totalLocations: number;
    urgentJobs: number;
    recentJobs: number;
  }> {
    return this.jobOpeningRepository.getPublicJobStats(tenantId);
  }
  async getRecentJobs(tenantId: string, limit: number = 5): Promise<JobOpening[]> {
    return this.jobOpeningRepository.getRecentJobs(tenantId, limit);
  }
  async getUrgentJobs(tenantId: string, limit: number = 10): Promise<JobOpening[]> {
    return this.jobOpeningRepository.getUrgentJobs(tenantId, limit);
  }
  async getSearchSuggestions(
    tenantId: string,
    query: string,
  ): Promise<{ titles: string[]; positions: string[] }> {
    return this.jobOpeningRepository.getSearchSuggestions(tenantId, query);
  }
  async getJobStats(tenantId: string): Promise<{
    total: number;
    draft: number;
    active: number;
    inactive: number;
    closed: number;
    archived: number;
  }> {
    return this.jobOpeningRepository.getJobStatsByTenant(tenantId);
  }
}
