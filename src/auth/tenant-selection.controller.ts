import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { AuthDatabaseService } from '../database/auth-database.service.js';
import { AuthService } from './auth.service.js';
import { SelectTenantDto } from './tenant-selection.dto.js';

interface TenantSelectionPrincipal {
  sessionId: string;
  userId: string;
}

interface TenantOptionRow {
  tenant_id: string;
  tenant_slug: string;
  tenant_name: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asDate(value: unknown): Date | undefined {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

async function getSelectionPrincipal(
  auth: AuthService,
  request: Request,
): Promise<TenantSelectionPrincipal> {
  const data = await auth.auth.api.getSession({
    headers: fromNodeHeaders(request.headers),
  });
  const rawSession: unknown = data?.session;
  const rawUser: unknown = data?.user;
  if (!isRecord(rawSession) || !isRecord(rawUser)) {
    throw new UnauthorizedException();
  }

  const session = rawSession;
  const user = rawUser;
  const expiresAt = asDate(session.expiresAt);
  const absoluteExpiresAt = asDate(session.absoluteExpiresAt);
  if (
    session.scope !== 'TENANT_SELECTION' ||
    session.tenantId != null ||
    session.membershipId != null ||
    typeof session.id !== 'string' ||
    typeof session.userId !== 'string' ||
    session.userId !== user.id ||
    typeof user.id !== 'string' ||
    typeof session.authVersion !== 'number' ||
    session.authVersion !== 1 ||
    !expiresAt ||
    expiresAt.getTime() <= Date.now() ||
    !absoluteExpiresAt ||
    absoluteExpiresAt.getTime() <= Date.now()
  ) {
    throw new UnauthorizedException();
  }

  return { sessionId: session.id, userId: user.id };
}

@ApiTags('authentication')
@Controller('auth/tenant-selection')
export class TenantSelectionController {
  constructor(
    private readonly auth: AuthService,
    private readonly database: AuthDatabaseService,
  ) {}

  @Get('options')
  @ApiOperation({
    summary: 'List active companies for an email-verified account',
  })
  async listOptions(@Req() request: Request) {
    const principal = await getSelectionPrincipal(this.auth, request);
    const options = await this.database.$queryRaw<TenantOptionRow[]>`
      SELECT tenant_id, tenant_slug, tenant_name
      FROM humora_app.resolve_tenant_login_options(
        ${principal.sessionId},
        ${principal.userId}
      )
    `;
    return options.map((option) => ({
      id: option.tenant_id,
      slug: option.tenant_slug,
      name: option.tenant_name,
    }));
  }

  @Post()
  @ApiOperation({ summary: 'Bind the verified session to one active company' })
  async selectTenant(
    @Req() request: Request,
    @Body() input: SelectTenantDto,
  ) {
    const principal = await getSelectionPrincipal(this.auth, request);
    const selection = await this.database.$queryRaw<
      { tenant_id: string }[]
    >`
      SELECT tenant_id
      FROM humora_app.bind_tenant_selection_session(
        ${principal.sessionId},
        ${principal.userId},
        ${input.tenantId}::uuid
      )
    `;
    if (selection.length === 0) {
      throw new ForbiddenException('Select one of your active companies.');
    }
    return { success: true };
  }
}
