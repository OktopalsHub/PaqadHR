import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentTenantMember, CurrentUser } from 'src/common/decorators';
import { TenantMemberRole } from 'src/common/enums';
import { Roles, TenantRoleGuard } from 'src/common/guards/tenant-member-role.guard';
import type { IAuthenticatedUserRequest, MemberContext } from 'src/common/interfaces';
import { FileUrlService } from 'src/common/services/file-url.service';
import { ManagerAccessService } from 'src/common/services/manager-access.service';

import { Public } from '../../../common/decorators';
import type { ICelebrationResponseDto } from '../../../common/interfaces/icelebration-response-dto.interface';
import type { INewHiresResponseDto } from '../../../common/interfaces/inew-hires-response-dto.interface';
import type { ITenantMemberResponseDto } from '../../../common/interfaces/itenant-member-response-dto.interface';
import { TenantMemberMapper, TenantMemberResponseDto } from './dto/tenant-member-response.dto';
import { UpdateMemberProfileDto } from './dto/update-member-profile.dto';
import { UpdateTenantMemberStatusDto } from './dto/update-tenant-member-status.dto';
import { UpdateTenantMemberDto } from './dto/update-tenant-member.dto';
import { TenantMemberGuard } from './guards/tenant-members.guards';
import { TenantMembersService } from './tenant-members.service';

@ApiTags('Tenant Members')
@Controller('tenants/:tenantId')
@UseGuards(TenantMemberGuard)
export class TenantMembersController {
  constructor(
    private readonly tenantMembersService: TenantMembersService,
    private readonly fileUrlService: FileUrlService,
    private readonly managerAccessService: ManagerAccessService,
  ) {}
  @Get('members')
  @ApiOperation({
    summary: 'Get all tenant members with department information',
    description:
      'Returns a list of tenant members including their department, position, and user information',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant members retrieved successfully',
    type: [TenantMemberResponseDto],
  })
  async getTenantMembers(
    @Param('tenantId') tenantId: string,
    @CurrentTenantMember() viewer: MemberContext,
  ): Promise<ITenantMemberResponseDto[]> {
    const tenantMembers = await this.tenantMembersService.getTenantMembers(tenantId);
    return TenantMemberMapper.toResponseList(tenantMembers, this.fileUrlService, {
      viewerId: viewer.id,
      viewerIsAdmin:
        viewer.role === TenantMemberRole.OWNER || viewer.role === TenantMemberRole.ADMIN,
    });
  }
  @Get('members/summary')
  @ApiOperation({
    summary: 'Get lightweight employee summary',
    description:
      'Returns active employee and department counts without loading the employee directory',
  })
  /** Return lightweight employee and department metrics for the dashboard. */
  async getTenantMemberSummary(@Param('tenantId') tenantId: string) {
    return this.tenantMembersService.getTenantMemberSummary(tenantId);
  }
  @Get('profile')
  async getTenantMemberProfile(
    @Param('tenantId') tenantId: string,
    @CurrentUser() req: IAuthenticatedUserRequest,
  ): Promise<ITenantMemberResponseDto> {
    const member = await this.tenantMembersService.getTenantMemberProfile(
      req.auth.principalId,
      tenantId,
    );
    return TenantMemberMapper.toResponse(member, this.fileUrlService, {
      includeIdentityStatus: true,
    });
  }
  @Patch('profile')
  @ApiOperation({ summary: 'Update current member profile' })
  async updateTenantMemberProfile(
    @Param('tenantId') tenantId: string,
    @CurrentUser() req: IAuthenticatedUserRequest,
    @Body() updateDto: UpdateMemberProfileDto,
  ): Promise<ITenantMemberResponseDto> {
    const member = await this.tenantMembersService.updateTenantMember(
      tenantId,
      req.auth.principalId,
      updateDto,
    );
    return TenantMemberMapper.toResponse(member, this.fileUrlService, {
      includeIdentityStatus: true,
    });
  }
  @Get('roles')
  @Public()
  getTenantMemberRoles() {
    const roles = Object.values(TenantMemberRole).filter((role) => role !== TenantMemberRole.OWNER);
    return roles.map((role) => ({
      value: role,
      label: role.charAt(0).toUpperCase() + role.slice(1),
    }));
  }
  @Get('/members/:memberId')
  async getTenantMember(
    @Param('tenantId') tenantId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @CurrentTenantMember() member: MemberContext,
  ): Promise<ITenantMemberResponseDto> {
    await this.managerAccessService.assertAdminOrSelfOrManagerOf(member, memberId, tenantId);
    const result = await this.tenantMembersService.getTenantMember(memberId, tenantId);
    return TenantMemberMapper.toResponse(result, this.fileUrlService, {
      includeIdentityStatus: member.id === memberId,
    });
  }
  @Delete('/members/:memberId')
  @UseGuards(TenantRoleGuard)
  @Roles(TenantMemberRole.OWNER, TenantMemberRole.ADMIN)
  async removeTenantMember(
    @Param('tenantId') tenantId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @CurrentTenantMember() actor: MemberContext,
  ): Promise<void> {
    await this.tenantMembersService.removeTenantMember(memberId, tenantId, actor);
  }
  @Patch('/members/:memberId/status')
  @UseGuards(TenantRoleGuard)
  @Roles(TenantMemberRole.OWNER, TenantMemberRole.ADMIN)
  async updateTenantMemberStatus(
    @Param('tenantId') tenantId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() updateDto: UpdateTenantMemberStatusDto,
    @CurrentTenantMember() actor: MemberContext,
  ) {
    const updatedMember = await this.tenantMembersService.updateTenantMemberStatus(
      memberId,
      tenantId,
      updateDto.isActive,
      actor,
    );
    return TenantMemberMapper.toResponse(updatedMember, this.fileUrlService);
  }
  @Patch('/members/:memberId/profile')
  @ApiOperation({ summary: 'Update tenant member profile (admin or self)' })
  async updateTenantMemberProfileById(
    @Param('tenantId') tenantId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() updateDto: UpdateMemberProfileDto,
    @CurrentTenantMember() actor: MemberContext,
  ): Promise<ITenantMemberResponseDto> {
    await this.managerAccessService.assertAdminOrSelfOrManagerOf(actor, memberId, tenantId);
    const updated = await this.tenantMembersService.updateTenantMemberProfileById(
      memberId,
      tenantId,
      updateDto,
      actor.id,
    );
    return TenantMemberMapper.toResponse(updated, this.fileUrlService, {
      includeIdentityStatus: actor.id === memberId,
    });
  }

  @Patch('/members/:memberId')
  @UseGuards(TenantRoleGuard)
  @Roles(TenantMemberRole.OWNER, TenantMemberRole.ADMIN)
  @ApiOperation({
    summary: 'Update tenant member details',
    description: 'Update tenant member information such as department and reports to',
  })
  @ApiResponse({
    status: 200,
    description: 'Tenant member updated successfully',
    type: TenantMemberResponseDto,
  })
  async updateTenantMember(
    @Param('tenantId') tenantId: string,
    @Param('memberId', ParseUUIDPipe) memberId: string,
    @Body() updateDto: UpdateTenantMemberDto,
    @CurrentTenantMember() actor: MemberContext,
  ): Promise<ITenantMemberResponseDto> {
    const updatedMember = await this.tenantMembersService.updateTenantMemberById(
      memberId,
      tenantId,
      updateDto,
      actor,
    );
    return TenantMemberMapper.toResponse(updatedMember, this.fileUrlService);
  }
  @Get('new-hires')
  @ApiOperation({
    summary: 'Get new hires for the tenant',
    description: 'Returns a list of new hires within the last 2 months',
  })
  @ApiResponse({
    status: 200,
    description: 'New hires retrieved successfully',
    type: [Object],
  })
  async getNewHires(@Param('tenantId') tenantId: string): Promise<INewHiresResponseDto[]> {
    return this.tenantMembersService.getNewHires(tenantId);
  }
  @Get('celebrations')
  @ApiOperation({
    summary: 'Get upcoming celebrations for the tenant',
    description:
      'Returns employees with birthdays and work anniversaries for current month and next 2 months',
  })
  @ApiResponse({
    status: 200,
    description: 'Celebrations retrieved successfully',
    type: [Object],
  })
  async getCelebrations(@Param('tenantId') tenantId: string): Promise<ICelebrationResponseDto[]> {
    return this.tenantMembersService.getUpcomingCelebrations(tenantId);
  }
}
