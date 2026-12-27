import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/auth.guard.js';
import type {
  AuthenticatedRequest,
  TenantAuthenticatedContext,
} from '../../auth/auth-context.js';
import { RequireTenantPermission } from '../../auth/permission.decorator.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import {
  AssignMembershipRolesDto,
  CreateBranchDto,
  CreateInvitationDto,
  CreateRoleDto,
  UpdateMembershipBranchesDto,
  UpdateMembershipStatusDto,
  UpdateRolePermissionsDto,
} from './tenant-admin.dto.js';
import { ReferenceFormDto } from '../organization/reference-form.js';
import { TenantAdminService } from './tenant-admin.service.js';

function getPrincipal(
  request: AuthenticatedRequest,
): TenantAuthenticatedContext {
  if (!request.authContext) {
    throw new UnauthorizedException();
  }
  if (request.authContext.scope !== 'TENANT') {
    throw new ForbiddenException('Insufficient permissions.');
  }
  return request.authContext;
}

@ApiTags('tenant administration')
@Controller('tenant-admin')
@UseGuards(AuthGuard, PermissionGuard)
export class TenantAdminController {
  constructor(private readonly service: TenantAdminService) {}

  @Get('context')
  @ApiOperation({
    summary: 'Get the current company and membership permissions',
  })
  context(@Req() request: AuthenticatedRequest) {
    return this.service.context(getPrincipal(request));
  }

  @Get('members')
  @RequireTenantPermission('tenant.members.read')
  @ApiOperation({ summary: 'List members in accessible branches' })
  listMembers(@Req() request: AuthenticatedRequest) {
    return this.service.listMembers(getPrincipal(request));
  }

  @Get('invitations')
  @RequireTenantPermission('tenant.members.read')
  @ApiOperation({ summary: 'List pending member invitations' })
  listInvitations(@Req() request: AuthenticatedRequest) {
    return this.service.listInvitations(getPrincipal(request));
  }

  @Post('invitations')
  @RequireTenantPermission('tenant.members.invite')
  @ApiOperation({ summary: 'Invite a member by email' })
  createInvitation(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreateInvitationDto,
  ) {
    return this.service.createInvitation(getPrincipal(request), input);
  }

  @Delete('invitations/:invitationId')
  @RequireTenantPermission('tenant.members.invite')
  @ApiOperation({ summary: 'Revoke a pending invitation' })
  revokeInvitation(
    @Req() request: AuthenticatedRequest,
    @Param('invitationId') invitationId: string,
  ) {
    return this.service.revokeInvitation(getPrincipal(request), invitationId);
  }

  @Patch('members/:membershipId/status')
  @RequireTenantPermission('tenant.members.update')
  @ApiOperation({ summary: 'Activate, suspend, or revoke a member' })
  updateMembershipStatus(
    @Req() request: AuthenticatedRequest,
    @Param('membershipId') membershipId: string,
    @Body() input: UpdateMembershipStatusDto,
  ) {
    return this.service.updateMembershipStatus(
      getPrincipal(request),
      membershipId,
      input,
    );
  }

  @Post('invitations/:invitationId/resend')
  @RequireTenantPermission('tenant.members.invite')
  @ApiOperation({ summary: 'Send a replacement invitation link' })
  resendInvitation(
    @Req() request: AuthenticatedRequest,
    @Param('invitationId') invitationId: string,
  ) {
    return this.service.resendInvitation(getPrincipal(request), invitationId);
  }

  @Put('members/:membershipId/branches')
  @RequireTenantPermission('tenant.members.update')
  @ApiOperation({ summary: "Replace a member's accessible branches" })
  updateMembershipBranches(
    @Req() request: AuthenticatedRequest,
    @Param('membershipId') membershipId: string,
    @Body() input: UpdateMembershipBranchesDto,
  ) {
    return this.service.updateMembershipBranches(
      getPrincipal(request),
      membershipId,
      input,
    );
  }

  @Put('members/:membershipId/roles')
  @RequireTenantPermission('tenant.roles.manage')
  @ApiOperation({ summary: "Replace a member's tenant roles" })
  assignMembershipRoles(
    @Req() request: AuthenticatedRequest,
    @Param('membershipId') membershipId: string,
    @Body() input: AssignMembershipRolesDto,
  ) {
    return this.service.assignMembershipRoles(
      getPrincipal(request),
      membershipId,
      input,
    );
  }

  @Get('branches')
  @RequireTenantPermission('tenant.branches.read')
  @ApiOperation({ summary: 'List accessible branches' })
  listBranches(@Req() request: AuthenticatedRequest) {
    return this.service.listBranches(getPrincipal(request));
  }

  @Post('branches')
  @RequireTenantPermission('tenant.branches.manage')
  @ApiOperation({ summary: 'Create a tenant branch' })
  createBranch(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreateBranchDto,
  ) {
    return this.service.createBranch(getPrincipal(request), input);
  }

  @Get('branches/manage')
  @RequireTenantPermission('tenant.branches.manage')
  manageBranches(@Req() request: AuthenticatedRequest) {
    return this.service.listManagedBranches(getPrincipal(request));
  }

  @Get('branches/form-settings')
  @RequireTenantPermission('tenant.branches.manage')
  branchForm(@Req() request: AuthenticatedRequest) {
    return this.service.branchForm(getPrincipal(request));
  }
  @Put('branches/form-settings')
  @RequireTenantPermission('tenant.branches.manage')
  configureBranchForm(
    @Req() request: AuthenticatedRequest,
    @Body() input: ReferenceFormDto,
  ) {
    return this.service.configureBranchForm(getPrincipal(request), input);
  }

  @Put('branches/:id')
  @RequireTenantPermission('tenant.branches.manage')
  updateBranch(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CreateBranchDto,
  ) {
    return this.service.changeBranch(getPrincipal(request), id, input);
  }

  @Delete('branches/:id')
  @RequireTenantPermission('tenant.branches.manage')
  deleteBranch(
    @Req() request: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.changeBranch(getPrincipal(request), id);
  }

  @Get('roles')
  @RequireTenantPermission('tenant.roles.read')
  @ApiOperation({ summary: 'List tenant roles and permissions' })
  listRoles(@Req() request: AuthenticatedRequest) {
    return this.service.listRoles(getPrincipal(request));
  }

  @Get('permissions')
  @RequireTenantPermission('tenant.roles.read')
  @ApiOperation({ summary: 'List permissions available to tenant roles' })
  listPermissions() {
    return this.service.listPermissions();
  }

  @Post('roles')
  @RequireTenantPermission('tenant.roles.manage')
  @ApiOperation({ summary: 'Create a custom tenant role' })
  createRole(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreateRoleDto,
  ) {
    return this.service.createRole(getPrincipal(request), input);
  }

  @Patch('roles/:roleId/permissions')
  @RequireTenantPermission('tenant.roles.manage')
  @ApiOperation({ summary: "Replace a custom role's permissions" })
  updateRolePermissions(
    @Req() request: AuthenticatedRequest,
    @Param('roleId') roleId: string,
    @Body() input: UpdateRolePermissionsDto,
  ) {
    return this.service.updateRolePermissions(
      getPrincipal(request),
      roleId,
      input,
    );
  }
}
