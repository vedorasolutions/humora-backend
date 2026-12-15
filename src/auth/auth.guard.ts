import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { AuthDatabaseService } from '../database/auth-database.service.js';
import { AuthService } from './auth.service.js';
import type { AuthenticatedRequest } from './auth-context.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly database: AuthDatabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const sessionData = await this.auth.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    if (!sessionData) {
      throw new UnauthorizedException();
    }

    const rawSession: unknown = sessionData.session;
    if (!isRecord(rawSession)) {
      throw new UnauthorizedException();
    }
    const session = rawSession;
    const user = sessionData.user;
    const scope = session.scope;
    const authVersion = session.authVersion;
    const absoluteExpiresAt = asDate(session.absoluteExpiresAt);
    if (
      typeof user.id !== 'string' ||
      typeof user.email !== 'string' ||
      session.userId !== user.id ||
      typeof authVersion !== 'number' ||
      !Number.isSafeInteger(authVersion) ||
      authVersion < 1 ||
      !absoluteExpiresAt ||
      absoluteExpiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException();
    }

    const company = request.get('x-humora-company');
    if (company !== undefined) {
      if (
        scope !== 'PLATFORM' ||
        !UUID_PATTERN.test(company) ||
        request.get('x-humora-session') !== session.id ||
        typeof session.id !== 'string' ||
        session.tenantId != null ||
        session.membershipId != null
      )
        throw new ForbiddenException();
      const grants = await this.database.$queryRaw<{ code: string }[]>`
        SELECT code FROM humora_app.company_admin_permissions(
          ${user.id}, ${authVersion}::integer, ${company}::uuid
        )
      `;
      if (!grants.length) throw new ForbiddenException();
      request.authContext = {
        scope: 'TENANT',
        tenantId: company.toLowerCase(),
        membershipId: null,
        userId: user.id,
        email: user.email,
        authVersion,
        absoluteExpiresAt,
        actorId: 'platform:' + user.id,
        companyPermissions: grants.map((g) => g.code),
      };
      return true;
    }

    if (scope === 'PLATFORM') {
      if (session.tenantId != null || session.membershipId != null) {
        throw new UnauthorizedException();
      }
      const validity = await this.database.$queryRaw<{ valid: boolean }[]>`
        SELECT humora_app.is_platform_session_valid(
          ${user.id},
          ${authVersion}
        ) AS valid
      `;
      if (validity[0]?.valid !== true) {
        throw new UnauthorizedException();
      }

      request.authContext = {
        scope: 'PLATFORM',
        userId: user.id,
        email: user.email,
        authVersion,
        absoluteExpiresAt,
      };
      return true;
    }

    if (scope !== 'TENANT') {
      throw new UnauthorizedException();
    }

    const tenantId = session.tenantId;
    const membershipId = session.membershipId;
    if (
      typeof tenantId !== 'string' ||
      !UUID_PATTERN.test(tenantId) ||
      typeof membershipId !== 'string' ||
      membershipId.length === 0
    ) {
      throw new UnauthorizedException();
    }

    const validity = await this.database.$queryRaw<{ valid: boolean }[]>`
      SELECT humora_app.is_auth_session_valid(
        ${tenantId}::uuid,
        ${membershipId},
        ${user.id},
        ${authVersion}
      ) AS valid
    `;
    if (validity[0]?.valid !== true) {
      throw new UnauthorizedException();
    }

    request.authContext = {
      scope: 'TENANT',
      userId: user.id,
      email: user.email,
      tenantId,
      membershipId,
      actorId: membershipId,
      authVersion,
      absoluteExpiresAt,
    };
    return true;
  }
}
