import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../../auth/auth.guard.js';
import type {
  AuthenticatedRequest,
  PlatformAuthenticatedContext,
} from '../../auth/auth-context.js';
import { RequireSystemPermission } from '../../auth/permission.decorator.js';
import { PermissionGuard } from '../../auth/permission.guard.js';
import {
  CreateCompanyDto,
  InviteTenantAdminDto,
  UpdateCompanyStatusDto,
} from './platform-admin.dto.js';
import { PlatformAdminService } from './platform-admin.service.js';

function getPrincipal(
  request: AuthenticatedRequest,
): PlatformAuthenticatedContext {
  if (request.authContext?.scope !== 'PLATFORM') {
    throw new UnauthorizedException();
  }
  return request.authContext;
}

@ApiTags('platform administration')
@Controller('platform-admin/companies')
@UseGuards(AuthGuard, PermissionGuard)
export class PlatformAdminController {
  constructor(private readonly service: PlatformAdminService) {}

  @Get()
  @RequireSystemPermission('system.tenants.read')
  @ApiOperation({ summary: 'List companies and their Tenant Admin status' })
  listCompanies() {
    return this.service.listCompanies();
  }

  @Get('dashboard')
  @RequireSystemPermission('system.tenants.read')
  @ApiOperation({
    summary: 'Get aggregate company metrics and recent activity',
  })
  dashboard() {
    return this.service.dashboard();
  }

  @Post('payment-order')
  @RequireSystemPermission('system.tenants.create')
  createPaymentOrder(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreateCompanyDto,
  ) {
    return this.service.createPaymentOrder(getPrincipal(request), input);
  }

  @Post()
  @RequireSystemPermission('system.tenants.create')
  @ApiOperation({ summary: 'Create a company and invite its Tenant Admin' })
  createCompany(
    @Req() request: AuthenticatedRequest,
    @Body() input: CreateCompanyDto,
  ) {
    return this.service.createCompany(getPrincipal(request), input);
  }

  @Patch(':tenantId/status')
  @RequireSystemPermission('system.tenants.suspend')
  @ApiOperation({ summary: 'Activate or suspend a company' })
  updateCompanyStatus(
    @Req() request: AuthenticatedRequest,
    @Param('tenantId', new ParseUUIDPipe()) tenantId: string,
    @Body() input: UpdateCompanyStatusDto,
  ) {
    return this.service.updateCompanyStatus(
      getPrincipal(request),
      tenantId,
      input,
    );
  }

  @Post(':tenantId/invitations')
  @RequireSystemPermission('system.tenants.create')
  @ApiOperation({ summary: 'Invite the initial Tenant Admin for a company' })
  inviteTenantAdmin(
    @Req() request: AuthenticatedRequest,
    @Param('tenantId', new ParseUUIDPipe()) tenantId: string,
    @Body() input: InviteTenantAdminDto,
  ) {
    return this.service.inviteTenantAdmin(
      getPrincipal(request),
      tenantId,
      input,
    );
  }

  @Post(':tenantId/resend-invitation')
  @RequireSystemPermission('system.tenants.update')
  @ApiOperation({ summary: 'Resend a pending Tenant Admin invitation' })
  resendTenantAdminInvitation(
    @Req() request: AuthenticatedRequest,
    @Param('tenantId', new ParseUUIDPipe()) tenantId: string,
  ) {
    return this.service.resendTenantAdminInvitation(
      getPrincipal(request),
      tenantId,
    );
  }
}
